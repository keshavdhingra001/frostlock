package audit

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"sync"
	"time"
)

type Event struct {
	Seq       int            `json:"seq"`
	Timestamp string         `json:"timestampIso"`
	EventType string         `json:"eventType"`
	LeaseID   string         `json:"leaseId,omitempty"`
	ServiceID string         `json:"serviceId,omitempty"`
	Actor     string         `json:"actor"`
	Summary   string         `json:"summary"`
	Detail    map[string]any `json:"detail,omitempty"`
	PrevHash  string         `json:"prevHash"`
	EntryHash string         `json:"entryHash"`
}

// Chain emits append-only SHA-256 hash-chained JSONL audit records.
type Chain struct {
	mu       sync.Mutex
	out      io.Writer
	seq      int
	prevHash string
}

func NewChain(out io.Writer) *Chain {
	return &Chain{
		out:      out,
		prevHash: "0000000000000000000000000000000000000000000000000000000000000000",
	}
}

func (c *Chain) Emit(eventType, actor, serviceID, leaseID, summary string, detail map[string]any) Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seq++
	ev := Event{
		Seq:       c.seq,
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		EventType: eventType,
		LeaseID:   leaseID,
		ServiceID: serviceID,
		Actor:     actor,
		Summary:   summary,
		Detail:    detail,
		PrevHash:  c.prevHash,
	}
	raw, _ := json.Marshal(ev)
	sum := sha256.Sum256(append([]byte(ev.PrevHash+"|"), raw...))
	ev.EntryHash = hex.EncodeToString(sum[:])
	c.prevHash = ev.EntryHash
	if c.out != nil {
		line, _ := json.Marshal(ev)
		_, _ = c.out.Write(append(line, '\n'))
	}
	return ev
}
