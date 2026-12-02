//go:build linux

package control

import (
	"strings"
	"testing"
)

func TestContainerBufferText(t *testing.T) {
	text := networkText(NetworkSnapshot{BufferOnly: true, Receive: [3]int64{4096, 131072, 32 << 20}, Send: [3]int64{4096, 16384, 8 << 20}, ReceiveMax: 8 << 20, SendMax: 8 << 20})
	for _, forbidden := range []string{"congestion_control", "default_qdisc", "tcp_mem"} {
		if strings.Contains(text, forbidden) {
			t.Fatal(text)
		}
	}
	if strings.Count(text, " = ") != 2 {
		t.Fatal(text)
	}
}
