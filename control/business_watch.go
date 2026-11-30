package control

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	pb "github.com/petauron/glivela/internal/controlpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/wrapperspb"
)

type panelEventsServer struct {
	pb.UnimplementedPanelEventsServer
	store          *Store
	administrators []string
}

func (s *panelEventsServer) WatchBusiness(_ *emptypb.Empty, stream grpc.ServerStreamingServer[wrapperspb.BytesValue]) error {
	certificate, leaf, err := nodePeer(stream.Context())
	if err != nil {
		return err
	}
	if !slices.Contains(s.administrators, certificate) {
		return status.Error(codes.PermissionDenied, "management authorization required")
	}
	ctx, cancel := context.WithDeadline(stream.Context(), leaf.NotAfter)
	defer cancel()
	return s.store.watchBusiness(ctx, func(payload []byte) error {
		return stream.Send(wrapperspb.Bytes(payload))
	})
}

func (s *Store) signalBusinessChangeLocked() {
	if s.businessChanged != nil {
		close(s.businessChanged)
		s.businessChanged = nil
	}
}

func (s *Store) businessChanges() <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.businessChanged == nil {
		s.businessChanged = make(chan struct{})
	}
	return s.businessChanged
}

func marshalBusinessEvent(view BusinessInventory) ([]byte, error) {
	raw, err := json.Marshal(struct {
		BusinessInventory
		BusinessEventStream bool `json:"businessEventStream"`
	}{view, true})
	if len(raw) > maxMessage {
		return nil, errors.New("control: business inventory too large")
	}
	return raw, err
}

func (s *Store) businessEventSnapshot() ([]byte, error) {
	return marshalBusinessEvent(s.Business())
}

// Freshness and scheduled resume can change without an arriving receipt.
func businessEventDeadline(view BusinessInventory, now time.Time) time.Time {
	var next time.Time
	consider := func(at time.Time) {
		if at.After(now) && (next.IsZero() || at.Before(next)) {
			next = at
		}
	}
	for _, runtime := range view.Runtimes {
		consider(runtime.ReportedAt.Add(time.Minute + time.Nanosecond))
	}
	for _, availability := range view.Availability.Nodes {
		consider(availability.ResumeAt)
	}
	for _, pool := range view.RelayPools {
		for _, member := range pool.Members {
			consider(member.DrainResumeAt)
		}
	}
	for _, route := range view.Routes {
		if route.TrafficSample != nil {
			consider(route.TrafficSample.SampledAt.Add(time.Minute + time.Nanosecond))
		}
	}
	for _, account := range view.Accounts {
		consider(time.UnixMilli(account.Account.Plan.ExpiryTime))
	}
	return next
}

func (s *Store) watchBusiness(ctx context.Context, send func([]byte) error) error {
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	var previous []byte
	for ctx.Err() == nil {
		// Subscribe before reading so a concurrent update cannot strand a waiter.
		changed := s.businessChanges()
		now := time.Now()
		view := s.Business()
		raw, err := marshalBusinessEvent(view)
		if err != nil {
			return err
		}
		if !bytes.Equal(previous, raw) {
			if err := send(raw); err != nil {
				return err
			}
			previous = raw
		}
		if err := waitForBusinessEvent(ctx, changed, businessEventDeadline(view, now), keepalive.C, send); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func waitForBusinessEvent(ctx context.Context, changed <-chan struct{}, deadline time.Time, keepalive <-chan time.Time, send func([]byte) error) error {
	var expiry <-chan time.Time
	if !deadline.IsZero() {
		timer := time.NewTimer(time.Until(deadline))
		defer timer.Stop()
		expiry = timer.C
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-changed:
			return nil
		case <-expiry:
			return nil
		case <-keepalive:
			// An empty frame only keeps the connection alive. It never reads state.
			if err := send(nil); err != nil {
				return err
			}
		}
	}
}

func (s *Store) serveBusinessEvents(w http.ResponseWriter, r *http.Request) {
	writer := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	ctx, cancel := context.WithDeadline(r.Context(), r.TLS.PeerCertificates[0].NotAfter)
	defer cancel()
	started := false
	err := s.watchBusiness(ctx, func(payload []byte) error {
		deadlineErr := writer.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if deadlineErr != nil && !errors.Is(deadlineErr, http.ErrNotSupported) {
			return deadlineErr
		}
		started = true
		var err error
		if len(payload) == 0 {
			_, err = fmt.Fprint(w, ": keepalive\n\n")
		} else {
			_, err = fmt.Fprintf(w, "data: %s\n\n", payload)
		}
		if err != nil {
			return err
		}
		if err := writer.Flush(); err != nil {
			return err
		}
		if deadlineErr == nil {
			return writer.SetWriteDeadline(time.Time{})
		}
		return nil
	})
	if err != nil && !started && ctx.Err() == nil {
		http.Error(w, "business events unavailable", http.StatusServiceUnavailable)
	}
}
