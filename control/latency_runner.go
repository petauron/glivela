package control

import (
	"context"
	"errors"
	"log"
	"net"
	"strconv"
	"time"
)

func latencyDialConfig(source string) (string, *net.TCPAddr, error) {
	if source == "" {
		return "tcp", nil, nil
	}
	ip := net.ParseIP(source)
	if ip == nil {
		return "", nil, errors.New("control: invalid latency source")
	}
	if ip.To4() != nil {
		return "tcp4", &net.TCPAddr{IP: ip}, nil
	}
	return "tcp6", &net.TCPAddr{IP: ip}, nil
}

// A diagnostic step only opens and closes three TCP connections. No core,
// payload, DNS resolver, firewall or runtime reconciliation is involved.
func measureRouteLatencyOnce(ctx context.Context, client LatencyClient) (bool, error) {
	probe, err := client.LatencyExchange(ctx, nil)
	if err != nil || probe == nil {
		return false, err
	}
	if err := probe.Validate(); err != nil {
		return false, err
	}
	network, localAddr, err := latencyDialConfig(probe.Source)
	if err != nil {
		return false, err
	}
	result := LatencyResult{AttemptID: probe.AttemptID}
	dialer := net.Dialer{Timeout: 2 * time.Second, LocalAddr: localAddr}
	total := 0.0
	for i := 0; i < 3; i++ {
		if err := ctx.Err(); err != nil {
			return false, err
		}
		start := time.Now()
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(probe.Address, strconv.Itoa(probe.Port)))
		if err == nil {
			total += float64(time.Since(start)) / float64(time.Millisecond)
			result.Samples++
			_ = conn.Close()
		}
	}
	if result.Samples > 0 {
		value := total / float64(result.Samples)
		result.LatencyMillis = &value
	}
	// Reports acknowledge only this attempt; fetch another next iteration.
	_, err = client.LatencyExchange(ctx, &result)
	return true, err
}

func measureRouteLatency(ctx context.Context, client LatencyClient) error {
	_, err := measureRouteLatencyOnce(ctx, client)
	return err
}

// RunLatency polls bounded TCP latency probes on a landing/relay node using
// the existing authenticated gRPC channel. Idle nodes with no assigned probes
// perform no network dials.
func RunLatency(ctx context.Context, client *Client) {
	if client == nil {
		return
	}
	for ctx.Err() == nil {
		const maxBurst = 8
		drained := 0
		for i := 0; i < maxBurst && ctx.Err() == nil; i++ {
			step, cancel := context.WithTimeout(ctx, 15*time.Second)
			worked, err := measureRouteLatencyOnce(step, client)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					log.Print("Glivela latency measurement unavailable; routing unchanged")
				}
				break
			}
			if !worked {
				break
			}
			drained++
		}
		if drained == maxBurst {
			continue
		}
		timer := time.NewTimer(10 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		case <-client.nodeSignal(nodeSignalLatency):
			timer.Stop()
		}
	}
}
