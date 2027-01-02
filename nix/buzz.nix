{
  lib,
  stdenv,
  rustPlatform,
  autoPatchelfHook,
  cargo-tauri,
  cmake,
  dbus,
  fetchPnpmDeps,
  fetchurl,
  git,
  glib-networking,
  jq,
  libayatana-appindicator,
  nodejs_24,
  openssl,
  perl,
  pkg-config,
  pnpmConfigHook,
  pnpm_12,
  sqlite,
  webkitgtk_4_1,
  wrapGAppsHook4,
  buzzCli,
}:

let
  tauriConfig = builtins.fromJSON (builtins.readFile ../src-tauri/tauri.conf.json);
  goosePin = builtins.fromJSON (builtins.readFile ../runtime/goose-acp.json);
  rustTarget = stdenv.hostPlatform.rust.rustcTarget;
  gooseAsset = goosePin.assets.${rustTarget};
  pnpm = pnpm_12;
  cargoTauriHook = cargo-tauri.hook.override {
    cargo = rustPlatform.rust.cargo;
  };

  gooseArchive = fetchurl {
    url = gooseAsset.url;
    sha256 = gooseAsset.sha256;
  };
in
rustPlatform.buildRustPackage (finalAttrs: {
  pname = "buzz";
  version = tauriConfig.version;

  src = lib.cleanSourceWith {
    src = ../.;
    filter =
      path: type:
      lib.cleanSourceFilter path type
      && !(builtins.elem (baseNameOf path) [
        "dist"
        "node_modules"
        "target"
      ]);
  };

  cargoHash = "sha256-vGx3bQT/biJ6pj0+6Sme2BMKvEoseqJk4gGPEUd1QWA=";

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    inherit pnpm;
    fetcherVersion = 5;
    hash = "sha256-r/CpZYKlyEBeatFOtQO7vyO0uTMvsG9hKHOW280rja0=";
  };

  nativeBuildInputs = [
    autoPatchelfHook
    cargoTauriHook
    cmake
    jq
    nodejs_24
    perl
    pkg-config
    pnpm
    pnpmConfigHook
    wrapGAppsHook4
  ];

  buildInputs = [
    openssl
    sqlite
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    dbus
    glib-networking
    libayatana-appindicator
    webkitgtk_4_1
  ];

  runtimeDependencies = [ stdenv.cc.cc.lib ];

  buildAndTestSubdir = "src-tauri";
  tauriBundleType = "deb";
  tauriBuildFlags = [
    "--ci"
    "--no-sign"
  ];
  cargoBuildFlags = [ "--locked" ];

  postPatch = ''
    jq 'del(.build.beforeBuildCommand)' src-tauri/tauri.conf.json > tauri.conf.json.new
    mv tauri.conf.json.new src-tauri/tauri.conf.json

    for libappindicatorRs in $cargoDepsCopy/*/libappindicator-sys-*/src/lib.rs; do
      if [[ -f "$libappindicatorRs" ]]; then
        substituteInPlace "$libappindicatorRs" \
          --replace-fail "libayatana-appindicator3.so.1" "${libayatana-appindicator}/lib/libayatana-appindicator3.so.1"
      fi
    done
  '';

  preBuild = ''
    export AWS_LC_SYS_USE_SYSTEM=0

    autoPatchelf -- node_modules/.pnpm

    pnpm build

    cargo build \
      --locked \
      --offline \
      -j "$NIX_BUILD_CORES" \
      --profile release \
      --target ${rustTarget} \
      --package buzz-agent-command

    mkdir -p src-tauri/resources/bin
    install -m 755 "target/${rustTarget}/release/buzz-agent-command" src-tauri/resources/bin/buzz-agent-command
    install -m 755 "${buzzCli}/bin/buzz" src-tauri/resources/bin/buzz
    tar -xOf "${gooseArchive}" goose-acp > src-tauri/resources/bin/goose-acp
    chmod 755 src-tauri/resources/bin/goose-acp
  '';

  preFixup = ''
    gappsWrapperArgs+=(
      --prefix PATH : "${lib.makeBinPath [ git ]}"
    )
  '';

  # The packaged application's tests are the repository's separate Vitest,
  # browser, and Rust test suites rather than cargo test for the final binary.
  doCheck = false;

  passthru = {
    inherit buzzCli;
    gooseVersion = goosePin.version;
    gooseRevision = goosePin.revision;
  };

  meta = {
    description = "Buzz desktop application built from source";
    homepage = "https://github.com/block/buzz-app";
    license = lib.licenses.asl20;
    mainProgram = "Buzz";
    platforms = lib.platforms.linux;
  };
})
