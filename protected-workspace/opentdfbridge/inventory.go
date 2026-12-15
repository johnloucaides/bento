package opentdfbridge

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strconv"
)

// Inventory is a projection of the supported logical model, not heap telemetry.
// Sizes are encoded JSON bytes (not RAM usage or ciphertext allocation).
type InventoryObject struct {
	ID         string   `json:"id"`
	Type       string   `json:"type"`
	Bytes      int      `json:"bytes"`
	Refs       []string `json:"refs"`
	Residency  string   `json:"residency"`
	Encryption string   `json:"encryption"`
	State      string   `json:"state"`
}

var errInventory = errors.New("unsupported document inventory")

func logicalID(parts ...string) string {
	b, _ := json.Marshal(parts)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
func projectInventory(data []byte) ([]InventoryObject, error) {
	if len(data) == 0 || len(data) > 256*1024*1024 {
		return nil, errInventory
	}
	if documentFormat(data) == "bento/type" { return projectTextInventory(data) }
	var doc struct {
		Format                  string
		DocID                   string
		Slides, Layouts         []json.RawMessage
		Assets                  map[string]json.RawMessage
		Fonts                   []json.RawMessage
		Theme                   json.RawMessage
		Collab, Blobs, Template json.RawMessage
	}
	if json.Unmarshal(data, &doc) != nil || doc.Format != "bento/slides" || doc.DocID == "" || len(doc.DocID) > 512 || len(doc.Slides) == 0 || len(doc.Collab) > 0 || len(doc.Blobs) > 0 || len(doc.Template) > 0 {
		return nil, errInventory
	}
	const maxObjects = 100000
	objects := []InventoryObject{}
	seen := map[string]bool{}
	add := func(id, kind string, size int, refs ...string) error {
		if len(objects) >= maxObjects || seen[id] {
			return errInventory
		}
		seen[id] = true
		if refs == nil {
			refs = []string{}
		}
		objects = append(objects, InventoryObject{id, kind, size, refs, "unknown", "unknown", "committed"})
		return nil
	}
	root := logicalID(doc.DocID, "document")
	if e := add(root, "document", len(data)); e != nil {
		return nil, e
	}
	if len(doc.Theme) > 0 {
		if e := add(logicalID(doc.DocID, "theme"), "theme", len(doc.Theme), root); e != nil {
			return nil, e
		}
	}
	assets := make(map[string]string, len(doc.Assets))
	keys := make([]string, 0, len(doc.Assets))
	for k := range doc.Assets {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if k == "" || len(k) > 512 {
			return nil, errInventory
		}
		var value string
		if json.Unmarshal(doc.Assets[k], &value) != nil {
			return nil, errInventory
		}
		id := logicalID(doc.DocID, "asset", k)
		assets[k] = id
		if e := add(id, "asset", len(doc.Assets[k]), root); e != nil {
			return nil, e
		}
	}
	for i, raw := range doc.Fonts {
		var f struct{ Asset string }
		if json.Unmarshal(raw, &f) != nil {
			return nil, errInventory
		}
		refs := []string{root}
		if id, ok := assets[f.Asset]; ok {
			refs = append(refs, id)
		}
		if e := add(logicalID(doc.DocID, "font", strconv.Itoa(i)), "font", len(raw), refs...); e != nil {
			return nil, e
		}
	}
	for _, group := range []struct {
		kind string
		rows []json.RawMessage
	}{{"slide", doc.Slides}, {"layout", doc.Layouts}} {
		for _, raw := range group.rows {
			var s struct {
				ID       string
				Elements []json.RawMessage
			}
			if json.Unmarshal(raw, &s) != nil || s.ID == "" || len(s.ID) > 512 {
				return nil, errInventory
			}
			sid := logicalID(doc.DocID, group.kind, s.ID)
			if e := add(sid, group.kind, len(raw), root); e != nil {
				return nil, e
			}
			for _, raw := range s.Elements {
				var el struct{ ID, Type, Src string }
				if json.Unmarshal(raw, &el) != nil || el.ID == "" || len(el.ID) > 512 || el.Type == "" {
					return nil, errInventory
				}
				refs := []string{sid}
				const prefix = "asset:"
				if len(el.Src) > len(prefix) && el.Src[:len(prefix)] == prefix {
					if id, ok := assets[el.Src[len(prefix):]]; ok {
						refs = append(refs, id)
					}
				}
				if e := add(logicalID(doc.DocID, group.kind, s.ID, "element", el.ID), "element", len(raw), refs...); e != nil {
					return nil, e
				}
			}
		}
	}
	return objects, nil
}

func projectTextInventory(data []byte) ([]InventoryObject,error) {
	id,_,e:=textProfile(data); if e!=nil{return nil,errInventory}
	var d struct { Body []json.RawMessage; Page json.RawMessage }
	if json.Unmarshal(data,&d)!=nil{return nil,errInventory}
	root:=logicalID(id,"document")
	rows:=[]InventoryObject{
		{root,"document",len(data),[]string{},"unknown","unknown","committed"},
		{logicalID(id,"page"),"page-spec",len(d.Page),[]string{root},"unknown","unknown","committed"},
	}
	tables:=map[string]int{}
	for _,raw:=range d.Body {
		var b struct { ID,Kind string; Cell *struct{Table string} }
		if json.Unmarshal(raw,&b)!=nil{return nil,errInventory}
		kind:="text-block";refs:=[]string{root}
		if b.Kind=="cell"&&b.Cell!=nil{
			kind="table-cell";tid:=logicalID(id,"table",b.Cell.Table);refs=append(refs,tid)
			if index,ok:=tables[tid];ok{rows[index].Bytes+=len(raw)}else{tables[tid]=len(rows);rows=append(rows,InventoryObject{tid,"table",len(raw),[]string{root},"unknown","unknown","committed"})}
		}
		rows=append(rows,InventoryObject{logicalID(id,"block",b.ID),kind,len(raw),refs,"unknown","unknown","committed"})
	}
	return rows,nil
}
