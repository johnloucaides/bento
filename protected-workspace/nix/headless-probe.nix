# Qualification package only, not an installed application or a Forge module.
# The caller MUST use Forge's locked nixpkgs and the reviewed Bento checkout.
{ pkgs }:
let
  goEnv = ''
    export GOTOOLCHAIN=local GO111MODULE=off CGO_ENABLED=0 GOPROXY=off GOSUMDB=off
    export GOCACHE="$TMPDIR/go-cache" HOME="$TMPDIR/home"
    mkdir -p "$GOCACHE" "$HOME"
  '';
  peer = pkgs.runCommand "bento-headless-isolation-peer" {
    nativeBuildInputs = [ pkgs.go ];
  } ''
    ${goEnv}
    mkdir -p "$out/bin"
    go build -trimpath -buildvcs=false -ldflags=-buildid= \
      -o "$out/bin/bento-isolation-probe" ${../test-fixtures/isolation-probe.go}
  '';
  closure = pkgs.closureInfo { rootPaths = [ peer ]; };
  manifest = pkgs.runCommand "bento-headless-probe-manifest.json" {
    nativeBuildInputs = [ pkgs.jq ];
  } ''
    jq -Rn --arg Bubblewrap "${pkgs.bubblewrap}/bin/bwrap" \
      --arg Executable "${peer}/bin/bento-isolation-probe" \
      '[inputs | select(length > 0)] | unique | {Bubblewrap:$Bubblewrap,Executable:$Executable,Closure:.}' \
      < "${closure}/store-paths" > "$out"
  '';
  harness = pkgs.runCommand "bento-headless-isolation-harness" {
    nativeBuildInputs = [ pkgs.go ];
  } ''
    ${goEnv}
    mkdir -p "$out/bin" work
    cp ${../opentdfbridge/renderer_launch.go} work/renderer_launch.go
    cp ${../opentdfbridge/renderer_launch_test.go} work/renderer_launch_test.go
    cp ${../opentdfbridge/renderer_probe_test.go} work/renderer_probe_test.go
    cd work
    go test -trimpath -buildvcs=false -ldflags=-buildid= -c \
      -o "$out/bin/bento-isolation-harness" \
      renderer_launch.go renderer_launch_test.go renderer_probe_test.go
  '';
  qualification = pkgs.writeShellScriptBin "bento-headless-qualify" ''
    set -eu
    export BENTO_ISOLATION_MANIFEST="${manifest}"
    export BENTO_UNSANDBOXED_PROBE="${peer}/bin/bento-isolation-probe"
    exec "${harness}/bin/bento-isolation-harness" -test.v -test.timeout=60s
  '';
in {
  inherit peer closure manifest harness qualification;
}
