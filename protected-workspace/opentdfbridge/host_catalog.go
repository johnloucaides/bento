package opentdfbridge

import (
	"context"
	"errors"
	"sort"
	"strings"
	"unicode/utf8"
)

// Registry is supplied by the trusted host. Titles are separately authorized
// metadata, not extracted by decrypting every workspace during a search.
type CatalogRecord struct{ ID, Title string }
type CatalogEntry struct {
	ID           string `json:"id"`
	Revision     string `json:"revision"`
	Title        string `json:"title"`
	CanEdit      bool   `json:"canEdit"`
	Availability string `json:"availability"`
	Format string `json:"format,omitempty"`
}
type CatalogPage struct {
	Entries []CatalogEntry `json:"entries"`
	Next    *string        `json:"next"`
}

var errCatalog = errors.New("catalog unavailable")

func catalogID(s string) bool {
	if len(s) != 32 {
		return false
	}
	for _, r := range s {
		if !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') {
			return false
		}
	}
	return true
}

// All functions are host-supplied, scoped to the authenticated session.
// read permission must cover the catalog title and workspace head metadata.
// launch must independently authorize and bind the exact revision at open.
type hostCatalog struct {
	registry func(context.Context) ([]CatalogRecord, error)
	allow    func(id string, write bool) bool
	head     func(context.Context, string) (string, error)
	launch   func(context.Context, string, string, string) error
}

func (c hostCatalog) list(ctx context.Context, query string, cursor *string, limit int) (CatalogPage, error) {
	out := CatalogPage{Entries: []CatalogEntry{}}
	if c.registry == nil || c.allow == nil || c.head == nil || limit < 1 || limit > 50 || !utf8.ValidString(query) || len(query) > 1024 || (cursor != nil && !catalogID(*cursor)) {
		return out, errCatalog
	}
	if err := ctx.Err(); err != nil {
		return out, err
	}
	records, err := c.registry(ctx)
	if err != nil || len(records) > 10000 {
		return out, errCatalog
	}
	records = append([]CatalogRecord(nil), records...)
	sort.Slice(records, func(i, j int) bool { return records[i].ID < records[j].ID })
	seen := map[string]bool{}
	q := strings.ToLower(query)
	for _, r := range records {
		if !catalogID(r.ID) || seen[r.ID] || !utf8.ValidString(r.Title) || len(r.Title) > 512 {
			return CatalogPage{}, errCatalog
		}
		seen[r.ID] = true
		if (cursor != nil && r.ID <= *cursor) || !c.allow(r.ID, false) || !strings.Contains(strings.ToLower(r.Title), q) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return CatalogPage{}, err
		}
		h, err := c.head(ctx, r.ID)
		if err != nil {
			return CatalogPage{}, errCatalog
		}
		if h == "" {
			continue
		}
		if !catalogID(h) {
			return CatalogPage{}, errCatalog
		}
		if !c.allow(r.ID, false) {
			continue
		}
		if len(out.Entries) == limit {
			next := out.Entries[len(out.Entries)-1].ID
			out.Next = &next
			break
		}
		out.Entries = append(out.Entries, CatalogEntry{ID:r.ID, Revision:h, Title:r.Title, CanEdit:c.allow(r.ID,true), Availability:"local"})
	}
	// Do not return accumulated metadata if authorization changed during listing.
	for _, r := range out.Entries {
		if !c.allow(r.ID, false) || (r.CanEdit && !c.allow(r.ID, true)) {
			return CatalogPage{}, errCatalog
		}
	}
	if err := ctx.Err(); err != nil {
		return CatalogPage{}, err
	}
	return out, nil
}
func (c hostCatalog) open(ctx context.Context, id, revision, mode string) (string, error) {
	if c.registry == nil || c.allow == nil || c.head == nil || c.launch == nil || !catalogID(id) || !catalogID(revision) || (mode != "view" && mode != "edit") {
		return "denied", nil
	}
	allowed := func() bool { return c.allow(id, false) && (mode != "edit" || c.allow(id, true)) }
	if !allowed() {
		return "denied", nil
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	records, err := c.registry(ctx)
	if err != nil || len(records) > 10000 {
		return "", errCatalog
	}
	found := false
	for _, r := range records {
		if r.ID == id {
			if found {
				return "", errCatalog
			}
			found = true
		}
	}
	if !found {
		return "denied", nil
	}
	h, err := c.head(ctx, id)
	if err != nil {
		return "", errCatalog
	}
	if !allowed() {
		return "denied", nil
	}
	if h != revision {
		return "stale", nil
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := c.launch(ctx, id, revision, mode); err != nil {
		return "", errCatalog
	}
	return "accepted", nil
}
