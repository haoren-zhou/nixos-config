{
  stateVersion,
  hardware,
  ...
}: {
  imports = [
    ./hardware-configuration.nix
    ../../modules/hardware/${hardware}.nix
    ../../modules/common
    ../../modules/desktop
  ];

  nixpkgs.config.allowUnfree = true;

  services.openssh = {
    enable = true;
    ports = [39182];
    settings = {
      PasswordAuthentication = false;
      AllowUsers = null;
      PermitRootLogin = "prohibit-password";
    };
  };
  networking.firewall.allowedTCPPorts = [39182];

  networking.wg-quick.interfaces.wg0 = {
    configFile = "/etc/nixos/wireguard/wg0.conf";
    autostart = false;
  };

  networking.firewall.checkReversePath = "loose";

  # windows dual-boot
  boot.loader.limine.extraEntries = ''
    /Windows
      protocol: efi_chainload
      image_path: guid(c9db70df-ce04-40c5-861e-392ea2b1cb75):/EFI/Microsoft/Boot/bootmgfw.efi
  '';

  system.stateVersion = stateVersion;
}
