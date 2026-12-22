package hub

import (
	"sync"
	"testing"
	"time"
)

// Players switching between the same two games in opposite directions request
// the locks in opposite orders, which must not deadlock.
func TestLockGamesOppositeOrder(t *testing.T) {
	h := New(nil, nil, nil)
	var wg sync.WaitGroup
	for _, ids := range [][2]string{{"a", "b"}, {"b", "a"}} {
		wg.Go(func() {
			for range 20000 {
				h.lockGames(ids[0], ids[1])()
			}
		})
	}
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("deadlock")
	}
	if len(h.locks) != 0 {
		t.Fatalf("%d locks not released", len(h.locks))
	}
}

func TestLockGamesEmptyAndDuplicate(t *testing.T) {
	h := New(nil, nil, nil)
	for _, ids := range [][2]string{{"a", ""}, {"", "a"}, {"a", "a"}} {
		unlock := h.lockGames(ids[0], ids[1])
		if len(h.locks) != 1 || h.locks["a"] == nil {
			t.Fatalf("%q: locks %v", ids, h.locks)
		}
		unlock()
	}
	if len(h.locks) != 0 {
		t.Fatalf("%d locks not released", len(h.locks))
	}
}
