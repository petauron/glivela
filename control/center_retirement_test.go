package control

import (
	"context"
	"strings"
	"testing"
	"time"

	glivela "github.com/petauron/glivela"
)

func TestCenterRetirementRefusesForeignAndAmbiguousIdentity(t *testing.T) {
	id := strings.Repeat("a", 64)
	node := Node{ID: "runtime-one", CertificateID: id}
	s := &Store{
		business:     &businessState{material: glivela.ImportMaterial{Ownership: &glivela.BusinessOwnership{}}},
		nodes:        map[string]Node{id: node},
		hostBindings: map[string]string{"runtime-one": "host-one"},
	}
	changed := time.Now().Add(-10 * time.Minute)
	s.availability.Nodes = map[string]Availability{"runtime-one": {Reason: "maintenance", ChangedAt: changed}}
	for _, request := range []CenterRetirementRequest{
		{AgentID: "host-two"},
		{AgentID: "host-one", Target: &CenterRetirementTarget{ID: "runtime-one", CertificateID: strings.Repeat("b", 64)}},
	} {
		if _, err := s.CenterRetirement(context.Background(), request); err == nil {
			t.Fatal("foreign target accepted")
		}
	}
	second := strings.Repeat("c", 64)
	s.nodes[second] = Node{ID: "runtime-two", CertificateID: second}
	s.hostBindings["runtime-two"] = "host-one"
	s.availability.Nodes["runtime-two"] = Availability{Reason: "maintenance", ChangedAt: changed}
	if _, err := s.CenterRetirement(context.Background(), CenterRetirementRequest{AgentID: "host-one"}); err == nil {
		t.Fatal("ambiguous target was previewed")
	}
}

func TestCenterRetirementReadsOnlyMatchingTombstone(t *testing.T) {
	id := strings.Repeat("a", 64)
	s := &Store{business: &businessState{material: glivela.ImportMaterial{
		Ownership: &glivela.BusinessOwnership{},
		RetiredLandings: map[string]glivela.RetiredLanding{
			"runtime-one": {CenterAgentID: "host-one", CenterEntry: true, CertificateID: id, Revision: 5},
		},
	}}}
	view, err := s.CenterRetirement(context.Background(), CenterRetirementRequest{AgentID: "host-one"})
	if err != nil || !view.Retired || view.Target != (CenterRetirementTarget{"runtime-one", id, 5, true}) {
		t.Fatalf("exact saved retirement not returned: %+v, %v", view, err)
	}
	if _, err := s.CenterRetirement(context.Background(), CenterRetirementRequest{AgentID: "host-two", Target: &view.Target}); err == nil {
		t.Fatal("another host replayed the saved retirement")
	}
}
