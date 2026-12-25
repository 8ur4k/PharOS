-- Headphones that are connected or plugged in take over the sound, as on a Mac. WirePlumber alone goes by
-- numbers and by the last choice in Settings, and on Macs the built-in speakers have the highest number.
present = {}

SimpleEventHook {
  name = "pharos/headphones",
  before = "default-nodes/find-selected-default-node",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "select-default-node" },
      Constraint { "default-node.type", "=", "audio.sink" },
    },
  },
  execute = function (event)
    local nodes = event:get_data ("available-nodes")
    local now, new = {}, nil
    for _, node in ipairs (nodes and nodes:parse () or {}) do
      local name = node ["node.name"]
      if node ["device.api"] == "bluez5" or name:find ("Headphones", 1, true) then
        now [name] = true
        if not present [name] then new = name end
      end
    end
    present = now
    if new then
      local metadata = event:get_source ():call ("get-object-manager", "metadata"):lookup {
        Constraint { "metadata.name", "=", "default" },
      }
      metadata:set (0, "default.configured.audio.sink", "Spa:String:JSON", Json.Object { ["name"] = new }:to_string ())
    end
  end
}:register ()
