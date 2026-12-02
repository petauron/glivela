//go:build linux

package control

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type entryCommandOutput struct{ bytes.Buffer }

func (o *entryCommandOutput) Write(p []byte) (int, error) {
	if len(p) > (1<<20)-o.Len() {
		return 0, errors.New("control: local command output exceeds limit")
	}
	return o.Buffer.Write(p)
}

func nativeEntryCommand(ctx context.Context, binary string, arguments ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, binary, arguments...)
	command.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C", "LC_ALL=C", "TZ=UTC"}
	command.WaitDelay = time.Second
	var output entryCommandOutput
	command.Stdout = &output
	if command.Run() != nil {
		return nil, errors.New("control: native entry command unavailable")
	}
	return output.Bytes(), nil
}

func inspectNativeEntry(ctx context.Context, driver SystemdDriver) (nativeEntryProcess, error) {
	var result nativeEntryProcess
	if driver.InitSystem == "openrc" {
		return inspectOpenRCEntry(ctx, driver)
	}
	if _, err := driver.installationNames(); err != nil {
		return result, err
	}
	raw, err := nativeEntryCommand(ctx, "/usr/bin/systemctl", "show", driver.Unit, "--property=ActiveState,SubState,MainPID,ControlPID,InvocationID,ExecMainStartTimestamp")
	if err != nil {
		return result, err
	}
	values := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			return result, errors.New("control: invalid native entry process evidence")
		}
		if _, exists := values[key]; exists {
			return result, errors.New("control: duplicate native entry process evidence")
		}
		values[key] = value
	}
	for _, key := range []string{"ActiveState", "SubState", "MainPID", "ControlPID", "InvocationID", "ExecMainStartTimestamp"} {
		if _, ok := values[key]; !ok {
			return result, errors.New("control: incomplete native entry process evidence")
		}
	}
	if len(values) != 6 {
		return result, errors.New("control: unexpected native entry process evidence")
	}
	result.PID, err = strconv.Atoi(values["MainPID"])
	if err != nil || result.PID < 0 {
		return result, errors.New("control: invalid native entry PID")
	}
	result.ControlPID, err = strconv.Atoi(values["ControlPID"])
	if err != nil || result.ControlPID < 0 {
		return result, errors.New("control: invalid native entry control PID")
	}
	result.Active = values["ActiveState"] != "inactive" && values["ActiveState"] != "failed"
	if !result.Active {
		return result, nil
	}
	if values["ActiveState"] != "active" || values["SubState"] != "running" {
		return result, errors.New("control: native entry is transitioning")
	}
	id, err := hex.DecodeString(values["InvocationID"])
	started, timeErr := time.Parse("Mon 2006-01-02 15:04:05 MST", values["ExecMainStartTimestamp"])
	if err != nil || len(id) != 16 || timeErr != nil || started.IsZero() || started.After(time.Now()) {
		return result, errors.New("control: invalid native entry generation")
	}
	result.Invocation = values["InvocationID"]
	result.StartedAt = started.UTC().Format(time.RFC3339Nano)
	return result, nil
}

func verifyNativeEntryProcess(driver SystemdDriver, state nativeEntryProcess, desired Desired) error {
	root := filepath.Join("/proc", strconv.Itoa(state.PID))
	executable, err := os.Stat(filepath.Join(root, "exe"))
	if err != nil {
		return errors.New("control: native entry executable unavailable")
	}
	installed, err := os.Stat(driver.Binary)
	if err != nil || !os.SameFile(executable, installed) {
		return errors.New("control: native entry executes another artifact")
	}
	config := filepath.Join("/run", strings.TrimSuffix(driver.Unit, ".service"), "configuration.json")
	raw, err := os.ReadFile(filepath.Join(root, "cmdline"))
	if err != nil || len(raw) > 64<<10 || !slices.Equal(strings.Split(strings.TrimSuffix(string(raw), "\x00"), "\x00"), []string{driver.Binary, "run", "-format", "json", "-config", config}) {
		return errors.New("control: native entry arguments differ from installed worker")
	}
	if err := verifyEntryConfigFile(config, desired.Config); err != nil {
		return err
	}
	// The signed worker declaration may grant only CAP_NET_BIND_SERVICE;
	// that ceiling stays valid when HY2 is later disabled in business config.
	return verifyEntryProcessResources(root, driver.WorkerUID, driver.WorkerGID, desired, true)
}

func (d *NativeEntryDriver) traffic(ctx context.Context, desired Desired) (*EntryTraffic, error) {
	before, err := d.verifiedProcess(ctx, desired)
	if err != nil {
		d.invalidateExecutableVerification()
		return nil, err
	}
	return d.trafficFromProcess(ctx, desired, before)
}

func (d *NativeEntryDriver) trafficFromProcess(ctx context.Context, desired Desired, before nativeEntryProcess) (*EntryTraffic, error) {
	if err := d.verifyTrafficExecutable(before, desired); err != nil {
		return nil, errors.Join(errNativeEntryChanged, err)
	}
	raw, queryErr := nativeEntryCommand(ctx, d.Binary, "api", "statsquery", "--server=127.0.0.1:10085")
	// Check even when the API failed, so a restart cannot retain a healthy receipt.
	if err := d.verifySameProcess(ctx, before); err != nil {
		d.invalidateExecutableVerification()
		return nil, errors.Join(errNativeEntryChanged, err)
	}
	if queryErr != nil {
		return nil, queryErr
	}
	return parseEntryTraffic(raw, desired, before.StartedAt)
}

// A cached digest is bounded to 30 seconds and the exact installed inode,
// kernel change time, ownership, permissions, size, worker generation and
// desired configuration. mtime alone cannot authorize reuse. A replacement,
// in-place rewrite (even with restored mtime), chmod/chown, new invocation or
// configuration revision forces the full pinned SHA256 before executing Xray.
// Startup, validation and service start continue to verify unconditionally.
func (d *NativeEntryDriver) verifyTrafficExecutable(process nativeEntryProcess, desired Desired) error {
	c := &d.executable
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	info, err := os.Lstat(d.Binary)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Size() > 128<<20 {
		c.info = nil
		return errors.New("control: unsafe installed artifact")
	}
	if c.info != nil && sameNativeExecutable(c.info, info) && c.binary == d.Binary && c.digest == d.BinarySHA256 && c.process == process && c.revision == desired.Revision && c.config == desired.ConfigSHA256 && now.Sub(c.checkedAt) >= 0 && now.Sub(c.checkedAt) < 30*time.Second {
		return nil
	}
	c.info = nil
	if err := verifyExecutableFile(d.Binary, d.BinarySHA256); err != nil {
		return err
	}
	after, err := os.Lstat(d.Binary)
	if err != nil || !sameNativeExecutable(info, after) {
		return errors.New("control: installed artifact changed during verification")
	}
	c.info, c.checkedAt = after, now
	c.binary, c.digest, c.config, c.revision, c.process = d.Binary, d.BinarySHA256, desired.ConfigSHA256, desired.Revision, process
	return nil
}

func sameNativeExecutable(a, b os.FileInfo) bool {
	if a == nil || b == nil || !os.SameFile(a, b) || a.Mode() != b.Mode() || a.Size() != b.Size() {
		return false
	}
	x, ok := a.Sys().(*syscall.Stat_t)
	y, other := b.Sys().(*syscall.Stat_t)
	return ok && other && x.Uid == y.Uid && x.Gid == y.Gid && x.Nlink == y.Nlink && x.Mtim == y.Mtim && x.Ctim == y.Ctim
}

func (d *NativeEntryDriver) invalidateExecutableVerification() {
	d.executable.mu.Lock()
	defer d.executable.mu.Unlock()
	d.executable.info = nil
}
