{
  config,
  lib,
  ...
}: let
  palette = import ../../palette.nix {inherit lib;};
  inherit (palette) colors;
  argb = color: "0xff${lib.removePrefix "#" color}";
in {
  programs.swayimg = {
    enable = true;
    initLua = ''
      local viewer = swayimg.viewer
      local gallery = swayimg.gallery

      viewer.set_window_background(${argb colors.background})

      gallery.window_color = ${argb colors.background}
      gallery.unselected_color = ${argb colors.surface}
      gallery.selected_color = ${argb colors.surface-raised}
      gallery.border_color = ${argb colors.accent}
      gallery.border_size = 2
      gallery.pstore = true

      swayimg.imagelist.adjacent = true

      swayimg.text.font = "JetBrainsMono Nerd Font"
      swayimg.text.size = 12
      swayimg.text.color = ${argb colors.text}

      local function bind_pan(key, dx, dy)
        viewer.on_key(key, function()
          local pos = viewer.get_position()
          local size = swayimg.get_window_size()
          viewer.set_abs_position(
            pos.x + dx * math.floor(size.width / 10),
            pos.y + dy * math.floor(size.height / 10)
          )
        end)
      end

      bind_pan("h", 1, 0)
      bind_pan("j", 0, -1)
      bind_pan("k", 0, 1)
      bind_pan("l", -1, 0)
      viewer.on_key("Shift+k", function()
        viewer.default_scale = "keep"
        viewer.set_fix_scale("keep")
      end)

      local function bind_select(key, direction)
        gallery.on_key(key, function()
          gallery.select(direction)
        end)
      end

      bind_select("h", "left")
      bind_select("j", "down")
      bind_select("k", "up")
      bind_select("l", "right")
      bind_select("g", "first")
      bind_select("Shift+g", "last")
      bind_select("Ctrl+u", "pgup")
      bind_select("Ctrl+d", "pgdown")
    '';
  };

  xdg.mimeApps.defaultApplicationPackages = [
    config.programs.swayimg.package
  ];
}
