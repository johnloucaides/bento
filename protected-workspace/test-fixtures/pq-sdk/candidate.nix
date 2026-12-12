# Qualification only. Not imported by Forge's flake or any system module.
{ pkgs, forgeRoot, sourceHash, serviceVendorHash, cliVendorHash }:
let
  version = "0.32.0";
  rev = "5d54dfe16352f85a5a6e632784bec5cc3b603d59";
  validHash = h: builtins.isString h && builtins.match "sha256-[A-Za-z0-9+/]{43}=" h != null && h != pkgs.lib.fakeHash;
  go = if pkgs ? go_1_26 then pkgs.go_1_26 else throw "approved Go 1.26 toolchain missing";
  harden = import (forgeRoot + "/base/nix/hardening/apply.nix") { inherit pkgs; system = pkgs.stdenv.hostPlatform.system; };
  src = pkgs.fetchFromGitHub { owner = "opentdf"; repo = "platform"; inherit rev; hash = sourceHash; };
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
assert builtins.all validHash [ sourceHash serviceVendorHash cliVendorHash ];
assert pkgs.lib.versionAtLeast go.version "1.26.11";
assert pkgs.lib.versionOlder go.version "1.27";
assert pkgs.stdenv.hostPlatform.system == "x86_64-linux";
{
  inherit go src;
  opentdf = build { pname = "opentdf"; modRoot = "service"; vendorHash = serviceVendorHash; };
  otdfctl = build { pname = "otdfctl"; modRoot = "otdfctl"; vendorHash = cliVendorHash; };
}
