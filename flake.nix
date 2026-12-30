{
  inputs = {
    nixpkgs.url = "https://channels.nixos.org/nixos-unstable/nixexprs.tar.zst";

    flake-parts = {
      url = "github:hercules-ci/flake-parts";
      inputs.nixpkgs-lib.follows = "nixpkgs";
    };

    template-nix = {
      url = "github:Malix-Labs/Template-Nix";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
      };
    };
  };

  nixConfig = {
    extra-experimental-features = [
      "nix-command"
      "flakes"
      "pipe-operators"
    ];
    lint-url-literals = "warn";
    log-lines = 50;
  };

  outputs =
    inputs@{ flake-parts, template-nix, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [ template-nix.flakeModules.default ];

      perSystem =
        { config, pkgs, ... }:
        let
          packageJson = builtins.fromJSON (builtins.readFile ./package.json);

          pnpmDeps = pkgs.fetchPnpmDeps {
            pname = "${packageJson.name}-deps";
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./package.json
                ./pnpm-lock.yaml
              ];
            };
            fetcherVersion = 4;
            # fetcherVersion 4 produced a different FOD hash natively on aarch64-darwin
            # (https://github.com/Malix-Labs/Gemini-Web_Sync/actions/runs/52746863224).
            hash =
              {
                x86_64-linux = "sha256-jaBaZMkvu6TmDQm1q5PC22kByxo++V/1u4jpd+dq9Mc=";
                aarch64-linux = "sha256-jaBaZMkvu6TmDQm1q5PC22kByxo++V/1u4jpd+dq9Mc=";
                aarch64-darwin = "sha256-moKdDcEOLQfy8QQgT1f4OoCuy/Q3Mf78kUJXciXaz2A=";
              }
              .${pkgs.stdenv.hostPlatform.system};
          };

          gasPackage = pkgs.stdenvNoCC.mkDerivation {
            pname = packageJson.name;
            inherit (packageJson) version;
            src = pkgs.lib.fileset.toSource {
              root = ./.;
              fileset = pkgs.lib.fileset.unions [
                ./appsscript.json
                ./package.json
                ./pnpm-lock.yaml
                ./src
                ./tests
                ./tsconfig.json
                ./vite.config.ts
              ];
            };
            nativeBuildInputs = with pkgs; [
              nodejs_26
              pnpm
              pnpmConfigHook
            ];
            inherit pnpmDeps;
            buildPhase = ''
              runHook preBuild
              pnpm run build
              runHook postBuild
            '';
            installPhase = ''
              runHook preInstall
              cp -r dist "$out"
              runHook postInstall
            '';
          };

          notifyGeminiSkills = pkgs.writeShellApplication {
            name = "notify-gemini-skills";
            runtimeInputs = with pkgs; [
              coreutils
              curl
              jq
            ];
            text = builtins.readFile ./scripts/notify-gemini-skills.bash;
          };
        in
        {
          packages = {
            default = gasPackage;
            notify-gemini-skills = notifyGeminiSkills;
          };

          checks.check = gasPackage.overrideAttrs {
            pname = "${packageJson.name}-check";
            buildPhase = ''
              runHook preBuild
              pnpm run check
              runHook postBuild
            '';
            installPhase = ''
              touch "$out"
            '';
          };

          devShells.default = pkgs.mkShell {
            inputsFrom = [ config.devShells.template ];
            packages = with pkgs; [
              nodejs_26
              pnpm
              google-clasp
              git
              gh
            ];
          };
        };
    };
}
