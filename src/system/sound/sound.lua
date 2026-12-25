-- Volume and devices for each app, and the order in which devices take over the sound. All of it happens here, in
-- the program that connects apps and devices anyway. The menu bar and Settings only show and change what stands
-- in the metadata "pharos-sound":
--   apps          {id: {name, app, out: {volume, muted, device}, in: {the same}}}   what was chosen, kept for good
--   audio.sink    [{name, text, priority}]                                          the order, kept for good
--   audio.source  the same for microphones
--   here          [name]                                                            devices that are connected
--   streams       [{id, name, pid, out, in}]                                        apps that have sound open
lutils = require ("linking-utils")
cutils = require ("common-utils")

SIDES = { ["Stream/Output/Audio"] = "out", ["Stream/Input/Audio"] = "in" }
CLASSES = { ["audio.sink"] = "Audio/Sink", ["audio.source"] = "Audio/Source" }
-- programs that run others: there the name of the client tells who it is
RUNNERS = { ["python3"] = true, ["gjs"] = true, ["java"] = true, ["electron"] = true,
            ["wine-preloader"] = true, ["wine64-preloader"] = true }

state = State ("pharos-sound")
kept = state:load ()
board = nil                                          -- the metadata, once it is there
here = { ["audio.sink"] = {}, ["audio.source"] = {} }       -- connected now
boosted = {}                                         -- streams that have the booster, by serial
before = {}                                          -- connected when the computer was last used, not seen since

function read (text)
  local json = text and Json.Raw (text)
  return json and (json:is_object () or json:is_array ()) and json:parse () or {}
end
apps = read (kept ["apps"])
order = { ["audio.sink"] = read (kept ["audio.sink"]), ["audio.source"] = read (kept ["audio.source"]) }
for _, name in ipairs (read (kept ["here"])) do before [name] = true end

function publish (key, text)
  if board and board:find (0, key) ~= text then board:set (0, key, "Spa:String:JSON", text) end
end
function keep (key, text)
  if kept [key] ~= text then
    kept [key] = text
    state:save_after_timeout (kept)
  end
  publish (key, text)
end
function list_of (devices)
  local list = {}
  for _, d in ipairs (devices) do table.insert (list, Json.Object (d)) end
  return Json.Array (list):to_string ()
end

-- the app a stream belongs to: its id in the store, else its program; nil for what is no app
function owner (node)
  local p = node.properties
  local side = SIDES [p ["media.class"]]
  if not side or p ["node.link-group"] or p ["stream.monitor"] == "true" or p ["stream.capture.sink"] == "true"
      or p ["application.id"] == "org.gnome.VolumeControl" then
    return nil
  end
  if p ["media.role"] == "event" or p ["media.role"] == "Notification" then return "event", side, p end
  local client = cutils.get_object_manager ("client"):lookup { Constraint { "bound-id", "=", p ["client.id"], type = "gobject" } }
  local c = client and client.properties or p
  local binary, name = c ["application.process.binary"], c ["application.name"]
  return c ["pipewire.access.portal.app_id"] or not RUNNERS [binary] and binary or name or p ["node.name"], side, c
end

-- What makes an app louder than it is: gain, then x / (1 + x^8)^(1/8). Up to about 70% of full scale that changes
-- nothing, and above it loud parts round off instead of crackling.
function booster (gain)
  return ([[{ nodes = [
    { type = builtin name = g label = linear control = { Mult = %f Add = 0.0 } }
    { type = builtin name = p2 label = mult } { type = builtin name = p4 label = mult } { type = builtin name = p8 label = mult }
    { type = builtin name = one label = linear control = { Mult = 1.0 Add = 1.0 } }
    { type = builtin name = r2 label = sqrt } { type = builtin name = r4 label = sqrt } { type = builtin name = r8 label = sqrt }
    { type = builtin name = inv label = recip } { type = builtin name = o label = mult }
  ] links = [
    { output = "g:Out" input = "p2:In 1" } { output = "g:Out" input = "p2:In 2" }
    { output = "p2:Out" input = "p4:In 1" } { output = "p2:Out" input = "p4:In 2" }
    { output = "p4:Out" input = "p8:In 1" } { output = "p4:Out" input = "p8:In 2" }
    { output = "p8:Out" input = "one:In" } { output = "one:Out" input = "r2:In" }
    { output = "r2:Out" input = "r4:In" } { output = "r4:Out" input = "r8:In" }
    { output = "r8:Out" input = "inv:In" } { output = "g:Out" input = "o:In 1" } { output = "inv:Out" input = "o:In 2" }
  ] inputs = [ "g:In" ] outputs = [ "o:Out" ] }]]):format (gain)
end
-- Apps set "channelVolumes" when they change their own volume; "volume" is multiplied with it and belongs to us alone.
-- It follows the ear like all volumes here.
function set_volume (node)
  local id, side = owner (node)
  if not id then return end
  local wish, serial = apps [id] and apps [id][side] or {}, node.properties ["object.serial"]
  local v = wish.muted and 0 or tonumber (wish.volume) or 1
  local params
  if v > 1 then
    params = boosted [serial] and { "g:Mult", v + 0.0 } or { "audioconvert.filter-graph.0", booster (v) }
  elseif boosted [serial] then
    params = { "audioconvert.filter-graph.0", "" }
  end
  boosted [serial] = v > 1 or nil
  v = math.min (v, 1)
  node:set_param ("Props", Pod.Object {
    "Spa:Pod:Object:Param:Props", "Props", volume = v * v * v + 0.0, params = params and Pod.Struct (params),
  })
end
function streams ()
  return cutils.get_object_manager ("node"):iterate { Constraint { "media.class", "matches", "Stream/*/Audio" } }
end
function tell_streams ()
  local found, ids, still = {}, {}, {}
  for node in streams () do
    local serial = node.properties ["object.serial"]
    still [serial] = boosted [serial]
    local id, side, c = owner (node)
    if id then
      if not found [id] then
        found [id] = { id = id, name = c ["application.name"] or id, pid = tonumber (c ["application.process.id"]) or 0 }
        table.insert (ids, id)
      end
      found [id][side] = found [id][side] or node.state == "running"
    end
  end
  boosted = still
  table.sort (ids)
  local list = {}
  for _, id in ipairs (ids) do table.insert (list, found [id]) end
  publish ("streams", list_of (list))
end

SimpleEventHook {
  name = "pharos/volume",
  after = "node/restore-stream",
  interests = {
    EventInterest { Constraint { "event.type", "=", "node-added" }, Constraint { "media.class", "matches", "Stream/*/Audio" } },
  },
  execute = function (event) set_volume (event:get_subject ()) end
}:register ()
SimpleEventHook {
  name = "pharos/streams",
  after = "pharos/volume",
  interests = {
    EventInterest {
      Constraint { "event.type", "c", "node-added", "node-removed", "node-state-changed" },
      Constraint { "media.class", "matches", "Stream/*/Audio" },
    },
  },
  execute = tell_streams
}:register ()

-- the device chosen for the app, while it is connected; else the stream goes where all others go
SimpleEventHook {
  name = "pharos/device",
  before = "linking/find-defined-target",
  interests = { EventInterest { Constraint { "event.type", "=", "select-target" } } },
  execute = function (event)
    local _, om, si, props, flags, target = lutils:unwrap_select_target_event (event)
    local id, side = owner (si:get_associated_proxy ("node"))
    local device = not target and id and apps [id] and apps [id][side] and apps [id][side].device
    if not device then return end
    local found = om:lookup { type = "SiLinkable", Constraint { "node.name", "=", device } }
    if not found or not lutils.canLink (props, found)
        or not lutils.haveAvailableRoutes (found.properties, cutils.get_object_manager ("device")) then
      return
    end
    local fits, passthrough = lutils.checkPassthroughCompatibility (si, found)
    if fits then
      flags.can_passthrough = passthrough
      flags.has_defined_target = true
      event:set_data ("target", found)
    end
  end
}:register ()

function place (devices, name)
  for i, d in ipairs (devices) do if d.name == name then return i end end
end
function is_headphone (node)
  return node ["device.api"] == "bluez5" or node ["node.name"]:find ("Headphones", 1, true) ~= nil
end
-- A device that was never seen gets its place: headphones at the top, the others by the number WirePlumber gives them
function remember (devices, node)
  local priority = is_headphone (node) and 9999 or tonumber (node ["priority.session"]) or 0
  local at = #devices + 1
  for i, d in ipairs (devices) do if tonumber (d.priority) < priority then at = i break end end
  table.insert (devices, at, { name = node ["node.name"], text = node ["node.description"] or node ["node.name"], priority = priority })
end
function tell_here ()
  local list = {}
  for _, devices in pairs (here) do for name in pairs (devices) do table.insert (list, name) end end
  table.sort (list)
  publish ("here", Json.Array (list):to_string ())
  for name in pairs (before) do table.insert (list, name) end
  table.sort (list)
  kept ["here"] = Json.Array (list):to_string ()
  state:save_after_timeout (kept)
end

-- A device that is connected takes over from those below it in the order. A choice made by hand stays until then,
-- and until the chosen device goes; then the first one in the order is next.
SimpleEventHook {
  name = "pharos/order",
  before = { "default-nodes/find-selected-default-node", "default-nodes/find-stored-default-node" },
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "select-default-node" },
      Constraint { "default-node.type", "c", "audio.sink", "audio.source" },
    },
  },
  execute = function (event)
    local type = event:get_properties () ["default-node.type"]
    local key, devices, nodes = "default.configured." .. type, order [type], event:get_data ("available-nodes")
    local metadata = cutils.get_default_metadata_object ()
    local chosen = read (metadata:find (0, key)).name
    local now, changed, new = {}, false, nil
    for _, node in ipairs (nodes and nodes:parse () or {}) do
      local name = node ["node.name"]
      if node ["media.class"] == CLASSES [type] then
        now [name] = true
        if not place (devices, name) then remember (devices, node) end
        if not here [type][name] then
          changed = true
          if not before [name] then new = new or {}; new [name] = true end
          before [name] = nil
        end
      end
    end
    local gone = here [type][chosen] and not now [chosen]
    for name in pairs (here [type]) do changed = changed or not now [name] end
    here [type] = now
    if changed then
      keep (type, list_of (devices))
      tell_here ()
    end

    local first
    for i, d in ipairs (devices) do if now [d.name] then first = i break end end
    if not first then return end
    local top = devices [first].name
    if gone or (new and new [top] and now [chosen] and first < place (devices, chosen)) then
      metadata:set (0, key, "Spa:String:JSON", Json.Object { ["name"] = top }:to_string ())
    end
    -- above what was used earlier, below what is chosen now
    event:set_data ("selected-node-priority", 25000)
    event:set_data ("selected-node", top)
  end
}:register ()

board = ImplMetadata ("pharos-sound")
board:activate (Features.ALL, function (_, e)
  if e then
    Log.warning ("pharos-sound: " .. tostring (e))
    board = nil
    return
  end
  publish ("apps", kept ["apps"] or "{}")
  publish ("audio.sink", list_of (order ["audio.sink"]))
  publish ("audio.source", list_of (order ["audio.source"]))
  tell_here ()
  tell_streams ()
  board:connect ("changed", function (_, _, key, _, value)
    if not value or value == kept [key] or (key ~= "apps" and not order [key]) then return end
    if key == "apps" then
      apps = read (value)
      for node in streams () do set_volume (node) end
      Plugin.find ("standard-event-source"):call ("schedule-rescan", "linking")
    else
      order [key] = read (value)
      -- the new first one takes over at once
      for _, d in ipairs (order [key]) do
        if here [key][d.name] then
          cutils.get_default_metadata_object ():set (0, "default.configured." .. key, "Spa:String:JSON",
              Json.Object { ["name"] = d.name }:to_string ())
          break
        end
      end
    end
    kept [key] = value
    state:save_after_timeout (kept)
  end)
end)
