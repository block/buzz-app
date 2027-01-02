{
  lib,
  rustPlatform,
  fetchFromGitHub,
  cmake,
  openssl,
  perl,
  pkg-config,
}:

let
  appManifest = builtins.fromTOML (builtins.readFile ../src-tauri/Cargo.toml);
  buzzPin = appManifest.dependencies."buzz-audio-client";
in
rustPlatform.buildRustPackage {
  pname = "buzz-cli";
  version = "0.1.0-${lib.substring 0 12 buzzPin.rev}";

  src = fetchFromGitHub {
    owner = "block";
    repo = "buzz";
    rev = buzzPin.rev;
    hash = "sha256-gDP9NWdc5dNE92ifFzhtKgbxazDqh5aoEdVkDGOLY/w=";
  };

  cargoHash = "sha256-BIX1o44/Evyejnu40ao2KUEG1CfA6/XoSI3imHuTc34=";

  nativeBuildInputs = [
    cmake
    perl
    pkg-config
  ];

  buildInputs = [ openssl ];

  cargoBuildFlags = [
    "--locked"
    "--package"
    "buzz-cli"
  ];

  preBuild = ''
    export AWS_LC_SYS_USE_SYSTEM=0
  '';

  # The application only ships the CLI. Its upstream workspace's integration
  # tests require relay services that are outside this package's sandbox.
  doCheck = false;

  meta = {
    description = "Agent-first Buzz relay CLI bundled by the Buzz desktop app";
    homepage = "https://github.com/block/buzz";
    license = lib.licenses.asl20;
    mainProgram = "buzz";
    platforms = lib.platforms.linux;
  };
}
