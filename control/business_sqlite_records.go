package control

import (
	"encoding/json"
	"errors"
	"sort"
	"strconv"

	glivela "github.com/petauron/glivela"
)

type businessRowKey struct {
	section string
	id      string
}

type businessRows map[businessRowKey][]byte

type endpointAccounting struct {
	Used     int64
	Enabled  bool
	Schedule glivela.ImportResetSchedule
}

type credentialUsage struct {
	Account string
	Member  glivela.UsageMember
}

func (r businessRows) put(section, id string, value any) error {
	raw, err := json.Marshal(value)
	if err == nil {
		r[businessRowKey{section, id}] = raw
	}
	return err
}

func appendBusinessMap[T any](rows businessRows, section string, values map[string]T) error {
	for id, value := range values {
		if err := rows.put(section, id, value); err != nil {
			return err
		}
	}
	return nil
}

// Keep high-frequency accounting out of the cold rows. The reset schedule,
// cumulative sample watermark, quota flag and usage share one commit.
func businessAccountingRows(material glivela.ImportMaterial) (businessRows, error) {
	rows := make(businessRows)
	for _, account := range material.Plan.Accounts {
		if err := rows.put("account-balance", account.Account.ID, account.RetiredUsageBytes); err != nil {
			return nil, err
		}
		for _, member := range account.Usage {
			if err := rows.put("usage", member.CredentialID, credentialUsage{account.Account.ID, member}); err != nil {
				return nil, err
			}
		}
	}
	for i, endpoint := range material.Endpoints {
		if err := rows.put("endpoint-accounting", strconv.Itoa(i), endpointAccounting{endpoint.UsedBytes, endpoint.QuotaAppliedEnabled, endpoint.ResetSchedule}); err != nil {
			return nil, err
		}
	}
	if err := appendBusinessMap(rows, "traffic", material.TrafficCounters); err != nil {
		return nil, err
	}
	if err := appendBusinessMap(rows, "reset", material.ResetSchedules); err != nil {
		return nil, err
	}
	return rows, nil
}

func isBusinessAccountingRow(section string) bool {
	switch section {
	case "account-balance", "usage", "endpoint-accounting", "traffic", "reset":
		return true
	default:
		return false
	}
}

func encodeBusinessRows(material glivela.ImportMaterial) (businessRows, error) {
	rows, err := businessAccountingRows(material)
	if err != nil {
		return nil, err
	}
	for _, account := range material.Plan.Accounts {
		account.RetiredUsageBytes = 0
		if account.Usage != nil {
			account.Usage = []glivela.UsageMember{}
		}
		if err := rows.put("account", account.Account.ID, account); err != nil {
			return nil, err
		}
	}
	for i, endpoint := range material.Endpoints {
		endpoint.UsedBytes = 0
		endpoint.QuotaAppliedEnabled = false
		endpoint.ResetSchedule = glivela.ImportResetSchedule{}
		if err := rows.put("endpoint", strconv.Itoa(i), endpoint); err != nil {
			return nil, err
		}
	}
	// Each remaining object-valued collection uses one row per entity.
	// Scalars, provenance and the shape of empty collections use one metadata row.
	nilEndpoints := material.Endpoints == nil
	material.Plan = glivela.ImportPlan{}
	material.Endpoints = nil
	if material.TrafficCounters != nil {
		material.TrafficCounters = map[string]glivela.ImportTrafficCounters{}
	}
	if material.ResetSchedules != nil {
		material.ResetSchedules = map[string]glivela.ImportResetSchedule{}
	}
	raw, err := json.Marshal(material)
	if err != nil {
		return nil, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return nil, err
	}
	delete(fields, "plan")
	delete(fields, "endpoints")

	// Split top-level inventory maps with their existing JSON field names.
	// Keep scalar objects, including source identity, in metadata.
	for name, value := range fields {
		switch name {
		case "ownership", "retainedSource", "references", "trafficCounters", "resetSchedules":
			continue
		}
		if len(value) == 0 || value[0] != '{' {
			continue
		}
		var children map[string]json.RawMessage
		if err := json.Unmarshal(value, &children); err != nil {
			return nil, err
		}
		for id, child := range children {
			rows[businessRowKey{"inventory/" + name, id}] = child
		}
		fields[name] = json.RawMessage("{}")
	}
	if !nilEndpoints {
		fields["endpoints"] = json.RawMessage("[]")
	}
	return rows, rows.put("metadata", "", fields)
}

func decodeBusinessRows(rows businessRows) (glivela.ImportMaterial, error) {
	invalid := errors.New("control: invalid SQLite business records")
	var fields map[string]json.RawMessage
	var material glivela.ImportMaterial
	if err := json.Unmarshal(rows[businessRowKey{"metadata", ""}], &fields); err != nil || fields == nil {
		return material, invalid
	}

	accounts := map[string]glivela.ImportAccount{}
	endpoints := map[string]glivela.ImportEndpoint{}
	objects := map[string]map[string]json.RawMessage{}
	for key, raw := range rows {
		switch key.section {
		case "metadata":
			if key.id != "" {
				return material, invalid
			}
		case "account":
			var account glivela.ImportAccount
			if decodeSQLiteRow(raw, &account) != nil || account.Account.ID != key.id || len(account.Usage) != 0 || account.RetiredUsageBytes != 0 {
				return material, invalid
			}
			accounts[key.id] = account
		case "endpoint":
			var endpoint glivela.ImportEndpoint
			if decodeSQLiteRow(raw, &endpoint) != nil {
				return material, invalid
			}
			endpoints[key.id] = endpoint
		default:
			if isBusinessAccountingRow(key.section) {
				continue
			}
			const prefix = "inventory/"
			if len(key.section) <= len(prefix) || key.section[:len(prefix)] != prefix {
				return material, invalid
			}
			name := key.section[len(prefix):]
			if string(fields[name]) != "{}" {
				return material, invalid
			}
			if objects[name] == nil {
				objects[name] = map[string]json.RawMessage{}
			}
			objects[name][key.id] = raw
		}
	}
	for name, children := range objects {
		raw, err := json.Marshal(children)
		if err != nil {
			return material, invalid
		}
		fields[name] = raw
	}
	raw, err := json.Marshal(fields)
	if err != nil || decodeSQLiteRow(raw, &material) != nil {
		return material, invalid
	}
	for id, account := range accounts {
		if decodeSQLiteRow(rows[businessRowKey{"account-balance", id}], &account.RetiredUsageBytes) != nil {
			return material, invalid
		}
		accounts[id] = account
	}
	for i := 0; i < len(endpoints); i++ {
		id := strconv.Itoa(i)
		endpoint, ok := endpoints[id]
		var accounting endpointAccounting
		if !ok || decodeSQLiteRow(rows[businessRowKey{"endpoint-accounting", id}], &accounting) != nil {
			return material, invalid
		}
		endpoint.UsedBytes, endpoint.QuotaAppliedEnabled, endpoint.ResetSchedule = accounting.Used, accounting.Enabled, accounting.Schedule
		material.Endpoints = append(material.Endpoints, endpoint)
	}
	for key, row := range rows {
		switch key.section {
		case "usage":
			var usage credentialUsage
			if decodeSQLiteRow(row, &usage) != nil || usage.Member.CredentialID != key.id {
				return material, invalid
			}
			account, ok := accounts[usage.Account]
			if !ok {
				return material, invalid
			}
			account.Usage = append(account.Usage, usage.Member)
			accounts[usage.Account] = account
		case "traffic":
			var counters glivela.ImportTrafficCounters
			if decodeSQLiteRow(row, &counters) != nil || material.TrafficCounters == nil {
				return material, invalid
			}
			material.TrafficCounters[key.id] = counters
		case "reset":
			var schedule glivela.ImportResetSchedule
			if decodeSQLiteRow(row, &schedule) != nil || material.ResetSchedules == nil {
				return material, invalid
			}
			material.ResetSchedules[key.id] = schedule
		case "account-balance":
			if _, ok := accounts[key.id]; !ok {
				return material, invalid
			}
		case "endpoint-accounting":
			if _, ok := endpoints[key.id]; !ok {
				return material, invalid
			}
		}
	}
	// PlanImport sorts account and credential identities and validates the
	// complete accounting projection before it can be used by the controller.
	items := make([]glivela.ImportAccount, 0, len(accounts))
	for _, account := range accounts {
		items = append(items, account)
	}
	material.Plan, err = glivela.PlanImport(items)
	if err != nil || material.Validate() != nil {
		return material, invalid
	}
	return material, nil
}

func sortedBusinessRowKeys(rows businessRows) []businessRowKey {
	keys := make([]businessRowKey, 0, len(rows))
	for key := range rows {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].section == keys[j].section {
			return keys[i].id < keys[j].id
		}
		return keys[i].section < keys[j].section
	})
	return keys
}
