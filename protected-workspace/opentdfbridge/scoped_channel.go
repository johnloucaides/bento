package opentdfbridge

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
)

// The installed host creates one private connection per compartment. No
// listener, caller-selected identity, path, workspace, or credential here.
// The transport owner must authenticate the peer and close it on revocation.
const maxChannelFrame = 16 * 1024 * 1024

var errChannel = errors.New("invalid scoped channel request")

type channelRequest struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}
type channelResponse struct {
	ID     string `json:"id"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}
type catalogAPI interface {
	List(context.Context, string, *string, int) (CatalogPage, error)
	Launch(context.Context, string, string, string) (string, error)
}
type diagnosticAPI interface {
	Page(context.Context, string, *string, int) (InventoryPage, error)
	Close()
}
type revisionAPI interface {
	Read(context.Context, string) ([]byte, error)
	Commit(context.Context, string, string, []byte) (string, error)
}
type scopedReview struct {
 list func(context.Context,string)(ReviewSnapshot,error)
 create func(context.Context,CommentRequest)(CommentReceipt,error)
 act func(context.Context,ReviewActionRequest)(CommentReceipt,error)
 change func(context.Context,ChangeRequest)(CommentReceipt,error)
}
type editorChannel struct {
	revisions                  revisionAPI
	revision, documentID, mode string
	allow                      func(write bool) bool
	opened                     bool
	lastBase, lastOperation    string
	format                     string
	transfer                   documentTransfer
 review *scopedReview
 needsReload bool
}

func exactJSON(raw []byte, dst any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if len(raw) == 0 || raw[0] != '{' || d.Decode(dst) != nil {
		return errChannel
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return errChannel
	}
	return nil
}
func readFrame(r io.Reader) ([]byte, error) {
	var n uint32
	if e := binary.Read(r, binary.BigEndian, &n); e != nil {
		return nil, e
	}
	if n == 0 || n > maxChannelFrame {
		return nil, errChannel
	}
	b := make([]byte, n)
	_, e := io.ReadFull(r, b)
	return b, e
}
func writeFrame(w io.Writer, v any) error {
	b, e := json.Marshal(v)
	if e != nil || len(b) > maxChannelFrame {
		return errChannel
	}
	if e = binary.Write(w, binary.BigEndian, uint32(len(b))); e != nil {
		return e
	}
	n, e := w.Write(b)
	if e == nil && n != len(b) {
		return io.ErrShortWrite
	}
	return e
}
func documentIdentity(b []byte) (string, bool, error) {
	d := json.NewDecoder(bytes.NewReader(b))
	t, e := d.Token()
	if e != nil || t != json.Delim('{') {
		return "", false, errChannel
	}
	m := map[string]json.RawMessage{}
	for d.More() {
		k, e := d.Token()
		key, ok := k.(string)
		if e != nil || !ok || m[key] != nil {
			return "", false, errChannel
		}
		var raw json.RawMessage
		if d.Decode(&raw) != nil {
			return "", false, errChannel
		}
		m[key] = raw
	}
	if t, e = d.Token(); e != nil || t != json.Delim('}') {
		return "", false, errChannel
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return "", false, errChannel
	}
	var format, id string
	var ro bool
	if json.Unmarshal(m["format"], &format) != nil || (format != "bento/slides" && format != "bento/type") || json.Unmarshal(m["docId"], &id) != nil || id == "" || len(id) > 512 {
		return "", false, errChannel
	}
	if format == "bento/type" { return textProfile(b) }
	if raw := m["readonly"]; raw != nil && json.Unmarshal(raw, &ro) != nil {
		return "", false, errChannel
	}
	for _, k := range []string{"collab", "blobs", "template"} {
		if m[k] != nil {
			return "", false, errChannel
		}
	}
	return id, ro, nil
}

// Only one of catalog or editor can be attached to a channel. The editor's
// selected revision and document identity are trusted host inputs.
func serveScoped(ctx context.Context, conn io.ReadWriteCloser, catalog catalogAPI, editor *editorChannel, diagnostics diagnosticAPI) error {
	defer conn.Close()
	n := 0
	if catalog != nil {
		n++
	}
	if editor != nil {
		n++
	}
	if diagnostics != nil {
		n++
		defer diagnostics.Close()
	}
	if n != 1 {
		return errChannel
	}
	if editor != nil && (!catalogID(editor.revision) || editor.documentID == "" || editor.revisions == nil || editor.allow == nil || (editor.mode != "view" && editor.mode != "edit")) {
		return errChannel
	}
	if editor != nil { defer editor.transfer.reset() }
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			conn.Close()
		case <-done:
		}
	}()
	for {
		b, e := readFrame(conn)
		if e == io.EOF {
			return nil
		}
		if e != nil {
			return e
		}
		var q channelRequest
		e = exactJSON(b, &q)
		clear(b)
		if e != nil || !catalogID(q.ID) {
			return errChannel
		}
		r := channelResponse{ID: q.ID}
		closed := false
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if q.Method == "close" {
			var p struct{}
			if exactJSON(q.Params, &p) != nil {
				r.Error = "invalid"
			} else {
				r.Result = "closed"
				closed = true
			}
		} else if catalog != nil {
			r.Result, r.Error = dispatchCatalog(ctx, catalog, q)
		} else if editor != nil {
			r.Result, r.Error = editor.dispatch(ctx, q)
		} else {
			r.Result, r.Error = dispatchDiagnostics(ctx, diagnostics, q)
		}
		clear(q.Params)
		if e = writeFrame(conn, r); e != nil {
			return e
		}
		if closed {
			return nil
		}
	}
}
func dispatchCatalog(ctx context.Context, c catalogAPI, q channelRequest) (any, string) {
	switch q.Method {
	case "list":
		var p struct {
			Query  string
			Cursor *string
			Limit  int
		}
		if exactJSON(q.Params, &p) != nil || p.Limit < 1 || p.Limit > 50 || len(p.Query) > 1024 {
			return nil, "invalid"
		}
		v, e := c.List(ctx, p.Query, p.Cursor, p.Limit)
		if e != nil {
			return nil, "unavailable"
		}
		return v, ""
	case "launch":
		var p struct{ ID, Revision, Mode string }
		if exactJSON(q.Params, &p) != nil || !catalogID(p.ID) || !catalogID(p.Revision) || (p.Mode != "view" && p.Mode != "edit") {
			return nil, "invalid"
		}
		v, e := c.Launch(ctx, p.ID, p.Revision, p.Mode)
		if e != nil {
			return nil, "unavailable"
		}
		return v, ""
	default:
		return nil, "denied"
	}
}
func dispatchDiagnostics(ctx context.Context, d diagnosticAPI, q channelRequest) (any, string) {
	if q.Method != "list" {
		return nil, "denied"
	}
	var p struct {
		Revision string
		Cursor   *string
		Limit    int
	}
	if exactJSON(q.Params, &p) != nil || !catalogID(p.Revision) || p.Limit < 1 || p.Limit > 50 {
		return nil, "invalid"
	}
	v, e := d.Page(ctx, p.Revision, p.Cursor, p.Limit)
	if e != nil {
		return nil, "unavailable"
	}
	return v, ""
}
func (s *editorChannel) dispatch(ctx context.Context, q channelRequest) (any, string) {
	// Legacy small messages remain available only outside an active transfer.
	switch q.Method {
	case "open.begin", "open.chunk", "open.finish", "commit.begin", "commit.chunk", "commit.finish", "transfer.abort":
		return s.stream(ctx,q)
	}
	if s.transfer.id != "" {
		if !s.allow(false) { s.transfer.reset(); return nil,"denied" }
		return nil,"invalid"
	}
	if !s.allow(false) {
		if q.Method == "commit" {
			return map[string]string{"kind": "denied"}, ""
		}
		return nil, "denied"
	}
	switch q.Method {
 case "review.list","review.create","review.act","review.propose","review.decide":
  return s.dispatchReview(ctx,q)
	case "open":
		var p struct{}
		if exactJSON(q.Params, &p) != nil || s.opened {
			return nil, "invalid"
		}
		b, e := s.revisions.Read(ctx, s.revision)
		if e != nil {
			return nil, "unavailable"
		}
		defer clear(b)
		id, ro, e := documentIdentity(b)
		if e != nil || id != s.documentID || (s.format != "" && s.format != documentFormat(b)) {
			return nil, "invalid"
		}
		if !s.allow(false) {
			return nil, "denied"
		}
		if ro || !s.allow(true) {
			s.mode = "view"
		}
		s.format = documentFormat(b)
		s.opened = true
		return map[string]string{"revision": s.revision, "documentId": id, "json": string(b), "mode": s.mode}, ""
	case "commit":
		if !s.opened || s.mode != "edit" || !s.allow(true) {
			return map[string]string{"kind": "denied"}, ""
		}
		var p struct{ Base, Operation, JSON string }
		if exactJSON(q.Params, &p) != nil || !catalogID(p.Base) || !catalogID(p.Operation) {
			return nil, "invalid"
		}
		if p.Base != s.revision && (p.Base != s.lastBase || p.Operation != s.lastOperation) {
			return map[string]string{"kind": "conflict"}, ""
		}
		data := []byte(p.JSON)
		defer clear(data)
		return s.commitData(ctx,p.Base,p.Operation,data)
	default:
		return nil, "denied"
	}
}


// Shared finalization: no chunk publishes a revision before this check.
func (s *editorChannel) commitData(ctx context.Context, base, operation string, data []byte) (any,string) {
	if !s.opened || s.needsReload || s.mode != "edit" || !s.allow(false) || !s.allow(true) { return map[string]string{"kind":"denied"},"" }
	if base != s.revision && (base != s.lastBase || operation != s.lastOperation) { return map[string]string{"kind":"conflict"},"" }
	id, ro, e := documentIdentity(data)
	if e != nil || ro || id != s.documentID || documentFormat(data) != s.format {
		return nil, "invalid"
	}
	if !s.allow(false) || !s.allow(true) {
		return map[string]string{"kind": "denied"}, ""
	}
	rev, e := s.revisions.Commit(ctx, base, operation, data)
	if errors.Is(e, errConflict) {
		return map[string]string{"kind": "conflict"}, ""
	}
	if errors.Is(e, errPermission) {
		return map[string]string{"kind": "denied"}, ""
	}
	if e != nil || !catalogID(rev) || rev == base {
		return nil, "unavailable"
	}
	s.lastBase, s.lastOperation, s.revision = base, operation, rev
	if !s.allow(false) || !s.allow(true) {
		return map[string]string{"kind": "denied"}, ""
	}
	return map[string]string{"kind": "committed", "revision": rev, "operation": operation}, ""
}

 // The peer cannot select a workspace, actor, timestamp, or historical
 // revision. A review mutation advances the same scoped head as a save.
 func(s *editorChannel) dispatchReview(ctx context.Context,q channelRequest)(any,string){
  if !s.opened||s.format!="bento/type"||s.review==nil||!s.allow(false){return nil,"denied"}
  if s.needsReload&&q.Method!="review.decide"{return nil,"denied"}
  if q.Method=="review.list"{
   if _,ok:=textObject(q.Params);!ok{return nil,"invalid"}
   v,e:=s.review.list(ctx,s.revision)
   if errors.Is(e,errPermission)||!s.allow(false){return nil,"denied"}
   if e!=nil||v.Revision!=s.revision{return nil,"unavailable"}
   encoded,e:=json.Marshal(v);if e!=nil||len(encoded)>512*1024{clear(encoded);return nil,"unavailable"};clear(encoded)
   return v,""
  }
  if s.mode!="edit"||!s.allow(true){return map[string]string{"kind":"denied"},""}
  var base,op string;var run func()(CommentReceipt,error);accept:=false
  switch q.Method{
  case "review.create":
   m,ok:=textObject(q.Params,"base","operation","blockId","from","to","text")
   if !ok||len(m)!=6{return nil,"invalid"}
   var p CommentRequest
   if json.Unmarshal(m["base"],&p.Base)!=nil||json.Unmarshal(m["operation"],&p.Operation)!=nil||json.Unmarshal(m["blockId"],&p.BlockID)!=nil||json.Unmarshal(m["text"],&p.Text)!=nil||bytes.Equal(m["from"],[]byte("null"))||bytes.Equal(m["to"],[]byte("null"))||json.Unmarshal(m["from"],&p.From)!=nil||json.Unmarshal(m["to"],&p.To)!=nil||!validCommentRequest(p){return nil,"invalid"}
   base,op=p.Base,p.Operation;run=func()(CommentReceipt,error){return s.review.create(ctx,p)}
  case "review.act":
   m,ok:=textObject(q.Params,"base","operation","thread","kind","text")
   if !ok||len(m)!=5{return nil,"invalid"}
   var p ReviewActionRequest
   if json.Unmarshal(m["base"],&p.Base)!=nil||json.Unmarshal(m["operation"],&p.Operation)!=nil||json.Unmarshal(m["thread"],&p.Thread)!=nil||json.Unmarshal(m["kind"],&p.Kind)!=nil||json.Unmarshal(m["text"],&p.Text)!=nil||bytes.Equal(m["text"],[]byte("null"))||!validReviewAction(p){return nil,"invalid"}
   base,op=p.Base,p.Operation;run=func()(CommentReceipt,error){return s.review.act(ctx,p)}
  case "review.propose","review.decide":
   if s.review.change==nil{return nil,"denied"}
   var p ChangeRequest
   if q.Method=="review.propose"{
    m,ok:=textObject(q.Params,"base","operation","blockId","from","to","text")
    if !ok||len(m)!=6{return nil,"invalid"}
    for _,k:=range []string{"from","to","text"}{if bytes.Equal(m[k],[]byte("null")){return nil,"invalid"}}
    if json.Unmarshal(m["base"],&p.Base)!=nil||json.Unmarshal(m["operation"],&p.Operation)!=nil||json.Unmarshal(m["blockId"],&p.BlockID)!=nil||json.Unmarshal(m["from"],&p.From)!=nil||json.Unmarshal(m["to"],&p.To)!=nil||json.Unmarshal(m["text"],&p.Text)!=nil{return nil,"invalid"}
    p.Kind="change.propose"
   }else{
    m,ok:=textObject(q.Params,"base","operation","proposal","kind")
    if !ok||len(m)!=4{return nil,"invalid"}
    if json.Unmarshal(m["base"],&p.Base)!=nil||json.Unmarshal(m["operation"],&p.Operation)!=nil||json.Unmarshal(m["proposal"],&p.Proposal)!=nil||json.Unmarshal(m["kind"],&p.Kind)!=nil||(p.Kind!="change.accept"&&p.Kind!="change.reject"){return nil,"invalid"}
   }
   if !validChange(p){return nil,"invalid"}
   base,op=p.Base,p.Operation;accept=p.Kind=="change.accept"
   run=func()(CommentReceipt,error){return s.review.change(ctx,p)}
  default:return nil,"denied"
  }
  if s.needsReload&&(!accept||base!=s.lastBase||op!=s.lastOperation){return nil,"denied"}
  if base!=s.revision&&(base!=s.lastBase||op!=s.lastOperation){return map[string]string{"kind":"conflict"},""}
  r,e:=run()
  if errors.Is(e,errConflict){return map[string]string{"kind":"conflict"},""}
  if errors.Is(e,errPermission)||!s.allow(false)||!s.allow(true){return map[string]string{"kind":"denied"},""}
  if errors.Is(e,errRevision)||errors.Is(e,errReviewLimit){return map[string]string{"kind":"invalid"},""}
  if e!=nil||r.Operation!=op||!revisionID(r.Revision)||r.Revision==base{return nil,"unavailable"}
  s.lastBase,s.lastOperation,s.revision=base,op,r.Revision
  if accept{s.needsReload=true}
  return map[string]string{"kind":"committed","revision":r.Revision,"operation":op},""
 }
