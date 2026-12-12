package opentdfbridge

import (
 "go/build"
 "go/parser"
 "go/token"
 "os"
 "slices"
 "testing"
)

// Build selection is checked without resolving the external SDK. It is not
// proof of a PQ-capable provider or of the absence of all classical code.
func TestClassicalSessionBuildBoundary(t *testing.T) {
 const fixture = "classical_session_live_test.go"
 if _, err := os.Lstat("user_session.go"); !os.IsNotExist(err) { t.Fatal("ordinary classical session file exists or cannot be checked") }
 for _, tagged := range []bool{false,true} {
  c := build.Default
  c.GOOS = "linux"
  c.BuildTags = nil
  if tagged { c.BuildTags = []string{"opentdf_live"} }
  c.CgoEnabled = false
  p,err := c.ImportDir(".",0)
  if err != nil { t.Fatal(err) }
  if slices.Contains(p.GoFiles,fixture) || slices.Contains(p.CgoFiles,fixture) { t.Fatal("classical fixture selected as ordinary source") }
  if slices.Contains(p.TestGoFiles,fixture) != tagged { t.Fatal("unexpected classical test selection") }
  for _, name := range append(p.GoFiles,p.CgoFiles...) {
   f,err := parser.ParseFile(token.NewFileSet(),name,nil,0)
   if err!=nil { t.Fatal(err) }
   for _, obj := range f.Scope.Objects {
    if obj.Name=="NewUserAdapter" || obj.Name=="newClassicalQualificationAdapter" || obj.Name=="UserSession" || obj.Name=="classicalQualificationSession" { t.Fatal("classical session entry in ordinary source", name) }
   }
  }
 }
}
