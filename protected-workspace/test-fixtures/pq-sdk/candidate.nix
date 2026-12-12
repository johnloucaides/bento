# Qualification only. Not imported by Forge's flake or any system module.
{ pkgs, forgeRoot, sourceHash ? null, serviceVendorHash ? null, cliVendorHash ? null, discovery ? null }:
let
  version = "0.32.0";
  rev = "5d54dfe16352f85a5a6e632784bec5cc3b603d59";
  validHash = h: builtins.isString h && builtins.match "sha256-[A-Za-z0-9+/]{43}=" h != null && h != pkgs.lib.fakeHash;
  # Locked nixpkgs contains 1.26.10, below the candidate module minimum.
  # Candidate-only patch release, not a Forge-wide toolchain override.
  # Source checksum agrees with go.dev/dl and nixpkgs commit 73d1658b.
  baseGo = if pkgs ? go_1_26 then pkgs.go_1_26 else throw "locked Go 1.26 toolchain missing";
  go = assert baseGo.version == "1.26.10"; baseGo.overrideAttrs (_: {
    version = "1.26.12";
    src = pkgs.fetchurl {
      url = "https://go.dev/dl/go1.26.12.src.tar.gz";
      hash = "sha256-e6hJwtfQxIXHm+RGcKNpMQbmwWrbNz2NUPkvW9EAPAE=";
    };
  });
  # Only discovery exposes a fixed-output derivation with a placeholder.
  # It cannot return an application package.
  hashOrProbe = h: if h == null then pkgs.lib.fakeHash else h;
  validOptional = h: h == null || validHash h;
  source = hashOrProbe sourceHash;
  harden = import (forgeRoot + "/base/nix/hardening/apply.nix") { inherit pkgs; system = pkgs.stdenv.hostPlatform.system; };
  src = pkgs.fetchFromGitHub { owner = "opentdf"; repo = "platform"; inherit rev; hash = source; };
  build = { pname, modRoot, vendorHash }: harden ((pkgs.buildGoModule.override { inherit go; }) {
    inherit pname version src modRoot vendorHash;
    subPackages = [ "." ];
    env = { GOWORK = "off"; GOTOOLCHAIN = "local"; };
    postPatch = ''
      rm -f go.work go.work.sum
    '';
    doCheck = false; # separate unit and live qualification required
    nativeBuildInputs = [ pkgs.patchelf ];
    ldflags = [ "-s" "-w" ];
    postInstall = ''
      if [ "${modRoot}" != "${pname}" ]; then
        test -x "$out/bin/${modRoot}"
        mv "$out/bin/${modRoot}" "$out/bin/${pname}"
      fi
    '';
    postFixup = ''
      patchelf --set-interpreter ${pkgs.stdenv.cc.bintools.dynamicLinker} "$out/bin/${pname}"
    '';
    doInstallCheck = pkgs.stdenv.buildPlatform.canExecute pkgs.stdenv.hostPlatform;
    installCheckPhase = ''
      runHook preInstallCheck
      export HOME="$TMPDIR"
      "$out/bin/${pname}" --help > /dev/null
      runHook postInstallCheck
    '';
  });
in
assert go.version == "1.26.12";
assert pkgs.stdenv.hostPlatform.system == "x86_64-linux";
if discovery == null then
  assert builtins.all validHash [ sourceHash serviceVendorHash cliVendorHash ];
  {
    inherit go src;
    opentdf = build { pname = "opentdf"; modRoot = "service"; vendorHash = serviceVendorHash; };
    otdfctl = build { pname = "otdfctl"; modRoot = "otdfctl"; vendorHash = cliVendorHash; };
  }
else if discovery == "source" then
  assert validOptional sourceHash && serviceVendorHash == null && cliVendorHash == null;
  { probe = src; }
else if discovery == "service" then
  assert validHash sourceHash && validOptional serviceVendorHash && cliVendorHash == null;
  { probe = (build { pname = "opentdf"; modRoot = "service"; vendorHash = hashOrProbe serviceVendorHash; }).goModules; }
else if discovery == "cli" then
  assert validHash sourceHash && validOptional cliVendorHash && serviceVendorHash == null;
  { probe = (build { pname = "otdfctl"; modRoot = "otdfctl"; vendorHash = hashOrProbe cliVendorHash; }).goModules; }
else throw "unknown candidate discovery target"
