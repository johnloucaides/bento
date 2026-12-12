package opentdfbridge

import (
 "context"
 "testing"
)
func TestSnapshot(t *testing.T){ctx:=context.Background();active:=true;read:=func(_ context.Context,r string)([]byte,error){if r!=cid("a"){t.Fatal("wrong revision")};return []byte(documentFixture),nil};s,e:=newInventorySnapshot(ctx,cid("a"),read,func()bool{return active});if e!=nil{t.Fatal(e)};p,e:=s.Page(ctx,cid("a"),nil,3);if e!=nil||len(p.Objects)!=3||p.Next==nil{t.Fatal(p,e)};first:=p;p.Objects[1].Refs[0]="altered";p,e=s.Page(ctx,cid("a"),nil,3);if e!=nil||p.Objects[1].Refs[0]=="altered"{t.Fatal(p,e)};p,e=s.Page(ctx,cid("a"),first.Next,50);if e!=nil||len(p.Objects)!=7||p.Next!=nil||p.Snapshot!=first.Snapshot{t.Fatal(p,e)};p,e=s.Page(ctx,cid("b"),nil,3);if e!=nil||p.Kind!="stale"{t.Fatal(p,e)};active=false;p,e=s.Page(ctx,cid("a"),nil,3);if e!=nil||p.Kind!="denied"||len(p.Objects)!=0{t.Fatal(p,e)};active=true;p,_=s.Page(ctx,cid("a"),nil,3);if p.Kind!="denied"{t.Fatal(p)}}
func TestSnapshotAdmission(t *testing.T){ctx:=context.Background();calls:=0;read:=func(context.Context,string)([]byte,error){calls++;return []byte(documentFixture),nil};if _,e:=newInventorySnapshot(ctx,cid("a"),read,func()bool{return false});e==nil||calls!=0{t.Fatal(e,calls)};s,e:=newInventorySnapshot(ctx,cid("a"),read,func()bool{return true});if e!=nil{t.Fatal(e)};bad:="wrong_1";p,e:=s.Page(ctx,cid("a"),&bad,3);if e!=nil||p.Kind!="stale"{t.Fatal(p,e)};s.Close();p,_=s.Page(ctx,cid("a"),nil,3);if p.Kind!="denied"{t.Fatal(p)}}
