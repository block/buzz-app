{
  description = "Buzz desktop application source builds";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      rust-overlay,
    }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];

      rustToolchainConfig = builtins.fromTOML (builtins.readFile ./rust-toolchain.toml);

      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
      pkgsFor =
        system:
        import nixpkgs {
          inherit system;
          overlays = [ rust-overlay.overlays.default ];
        };
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = pkgsFor system;
          rustToolchain =
            (builtins.getAttr rustToolchainConfig.toolchain.channel pkgs.rust-bin.stable).minimal;
          rustPlatform = pkgs.makeRustPlatform {
            cargo = rustToolchain;
            rustc = rustToolchain;
          };
          buzz-cli = pkgs.callPackage ./nix/buzz-cli.nix { inherit rustPlatform; };
        in
        {
          inherit buzz-cli;
          buzz = pkgs.callPackage ./nix/buzz.nix {
            inherit rustPlatform;
            buzzCli = buzz-cli;
          };
          default = self.packages.${system}.buzz;
        }
      );

      checks = forAllSystems (system: {
        buzz = self.packages.${system}.buzz;
      });
    };
}
