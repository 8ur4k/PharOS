-- Volume and devices for each app, and the order in which devices take over the sound. All of it happens here, in
-- the program that connects apps and devices anyway. The menu bar and Settings only show and change what stands
-- in the metadata "pharos-sound":
--   apps          {id: {name, app, out: {volume, muted, device}, in: {the same}}}   what was chosen, kept for good
--   audio.sink    [{name, text, priority}]                                          the order, kept for good
--   audio.source  the same for microphones
--   here          [name]                                                            devices that are connected
--   streams       [{id, name, pid, out, in}]                                        apps that have sound open
--   recorders     [{id, name, pid, mic, camera, screens: [serial]}]                 apps that use them right now
--   private       {apps: [{id, name, program}], bypass, only: [the same]}           what recordings may not hear, kept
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

function client_of (node)
  return cutils.get_object_manager ("client"):lookup { Constraint { "bound-id", "=", node.properties ["client.id"], type = "gobject" } }
end
-- the app a stream belongs to: its id in the store, else its program
function who (node)
  local p, client = node.properties, client_of (node)
  local c = client and client.properties or p
  local binary, name, sandboxed = c ["application.process.binary"], c ["application.name"], c ["pipewire.access.portal.app_id"]
  return sandboxed ~= "" and sandboxed or not RUNNERS [binary] and binary or name or p ["node.name"], c
end
-- What comes through the portal, as every shared screen does, bears the number of the portal; the app tells its own, but
-- from inside a sandbox that means nothing out here.
function pid_of (c)
  if c ["pipewire.access"] == "portal" then
    return c ["pipewire.access.portal.app_id"] == "" and tonumber (c ["application.process.id"]) or nil
  end
  return tonumber (c ["client.api"] ~= "pipewire-pulse" and c ["pipewire.sec.pid"] or c ["application.process.id"])
end
-- the same for sound, and its side; nil for what is no app
function owner (node)
  local p = node.properties
  local side = SIDES [p ["media.class"]]
  if not side or p ["node.link-group"] or p ["stream.monitor"] == "true" or p ["stream.capture.sink"] == "true"
      or p ["application.id"] == "org.gnome.VolumeControl" or p ["pharos.order"] or p ["pharos.connect"] then
    return nil
  end
  if p ["media.role"] == "event" or p ["media.role"] == "Notification" then return "event", side, p end
  local id, c = who (node)
  return id, side, c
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
        found [id] = { id = id, name = c ["application.name"] or id, pid = pid_of (c) or 0 }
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
function source_of (node)
  for link in cutils.get_object_manager ("link"):iterate { Constraint { "link.input.node", "=", node.properties ["object.id"] } } do
    local from = cutils.get_object_manager ("node"):lookup { Constraint { "bound-id", "=", link.properties ["link.output.node"], type = "gobject" } }
    if from then return from.properties end
  end
  return {}
end
function tell_recorders ()
  local found, list = {}, {}
  local function add (id, c, what, serial)
    if not found [id] then
      found [id] = { id = id, name = c ["application.name"] or id, pid = pid_of (c) or 0 }
      table.insert (list, found [id])
    end
    if serial then
      found [id][what] = found [id][what] or {}
      table.insert (found [id][what], serial)
    else
      found [id][what] = true
    end
  end
  for node in cutils.get_object_manager ("node"):iterate { Constraint { "media.class", "matches", "Stream/Input/*" } } do
    if node.state == "running" then
      local id, _, c = owner (node)
      if id then
        add (id, c, "mic")
      elseif node.properties ["pharos.order"] then
        add ("pharos-replay", node.properties, "mic")
      elseif node.properties ["pharos.connect"] then
        add ("pharos-connect " .. node.properties ["application.name"], node.properties, node.properties ["media.class"] == "Stream/Input/Video" and "camera" or "mic")
      elseif node.properties ["media.class"] == "Stream/Input/Video" then
        local from = source_of (node)
        id, c = who (node)
        if node.properties ["pharos.replay"] == "true" then id = "pharos-replay" end
        if from ["media.class"] == "Video/Source" then
          add (id, c, "camera")
        elseif from ["media.class"] == "Stream/Output/Video" and from ["node.name"] == "gnome-shell" then
          add (id, c, "screens", tonumber (from ["object.serial"]))
        end
      end
    end
  end
  for _, one in ipairs (list) do one.screens = one.screens and Json.Array (one.screens) end
  table.sort (list, function (a, b) return a.id < b.id end)
  publish ("recorders", list_of (list))
end

-- Screen Privacy. A recording of the sound hears everything the loudspeakers get; as long as an app is private, it
-- hears a device of ours instead, to which all other apps play as well. Replay Buffer has one of its own, because it
-- may be allowed to hear private apps ("bypass"), or be told to hear certain apps "only".
private = read (kept ["private"])
feeds = { capture = { users = {}, clients = {}, links = {} }, replay = { users = {}, clients = {}, links = {} } }

function is_feed (props) return (props ["node.name"] or ""):find ("^pharos%-") ~= nil end
function known (node, list)
  local id, _, c = owner (node)
  if not id then return false end
  local pid = pid_of (c)
  -- GNOME starts each app in a unit of its own that bears its name: app-gnome-org.gnome.Ptyxis-1234.scope
  local unit = pid and ProcUtils.get_proc_info (pid):get_cgroup () or ""
  unit = unit:gsub ("\\x(%x%x)", function (hex) return string.char (tonumber (hex, 16)) end):lower ()
  local name, small = (node.properties ["application.name"] or c ["application.name"] or ""):lower (), id:lower ()
  for _, app in ipairs (list) do
    if small == app.id or small == app.program or name == app.name or unit:find ("-" .. app.id .. "-", 1, true)
        or unit:find ("-" .. app.id .. "@", 1, true) or unit:find ("-" .. app.id .. ".s", 1, true) then
      return true
    end
  end
  return false
end
function restricted (feed)
  return feed == feeds.replay and private.only ~= nil or #(private.apps or {}) > 0 and not (feed == feeds.replay and private.bypass)
end
function may_hear (feed, node)
  if feed == feeds.replay then
    return (private.bypass or not known (node, private.apps or {})) and (not private.only or known (node, private.only))
  end
  return not known (node, private.apps or {})
end
-- an app that takes the sound of others and plays it on, like an equalizer
function carries (node)
  return cutils.get_object_manager ("node"):lookup {
    Constraint { "media.class", "matches", "Audio/Sink*" }, Constraint { "client.id", "=", node.properties ["client.id"] },
  } ~= nil
end
function item_of (feed)
  return feed.node and cutils.get_object_manager ("session-item"):lookup { type = "SiLinkable", Constraint { "node.name", "=", feed.name } }
end
-- PulseAudio programs only record from what looks like a device. So that Settings and mixers do not show one more
-- loudspeaker, the feed is hidden from all but those that are linked to it.
function show (feed, client, seen)
  if not feed.id or not client or client ["bound-id"] == Core.get_own_bound_id () then return end
  if seen then feed.clients [client ["bound-id"]] = true end
  client:update_permissions { [feed.id] = feed.clients [client ["bound-id"]] and Perm.ALL or Perm.NONE }
end
-- every app that may be heard also plays to the feed; it is linked once its way to the loudspeakers stands
function fill (feed)
  local into = item_of (feed)
  if not into then return end
  for si in cutils.get_object_manager ("session-item"):iterate { type = "SiLinkable", Constraint { "media.class", "=", "Stream/Output/Audio" } } do
    local node, link = si:get_associated_proxy ("node"), feed.links [si.id]
    local wanted = owner (node) and not carries (node) and may_hear (feed, node)
    if link and not wanted then
      link:remove ()
      feed.links [si.id] = nil
    elseif wanted and not link and node.state == "running" then
      show (feed, client_of (node), true)              -- nobody can be linked to what is hidden from it
      link = SessionItem ("si-standard-link")
      if link:configure { ["out.item"] = si, ["in.item"] = into, ["passthrough"] = false, ["exclusive"] = false,
                          ["out.item.port.context"] = "output", ["in.item.port.context"] = "input",
                          ["main.item.id"] = si.id, ["target.item.id"] = into.id } then
        feed.links [si.id] = link
        link:register ()
        link:activate (Feature.SessionItem.ACTIVE, function (l, e)
          if e and feed.links [si.id] == l then
            Log.warning ("pharos-sound: " .. tostring (e))
            feed.links [si.id] = nil
            l:remove ()
          end
        end)
      end
    end
  end
end
function open_feed (feed, name)
  feed.name = "pharos-" .. name
  feed.node = Node ("adapter", {
    ["factory.name"] = "support.null-audio-sink", ["media.class"] = "Audio/Sink", ["node.name"] = feed.name,
    ["node.virtual"] = "true", ["audio.rate"] = 48000, ["audio.channels"] = 2, ["audio.position"] = "FL,FR",
  })
  feed.node:activate (Feature.Proxy.BOUND, function (node, e)
    if e or feed.node ~= node then return end
    feed.id = node ["bound-id"]
    for client in cutils.get_object_manager ("client"):iterate () do show (feed, client, false) end
  end)
end
function close_feed (feed)
  if feed.node and not next (feed.users) then
    feed.node:request_destroy ()
    feed.node, feed.id, feed.links, feed.clients = nil, nil, {}, {}
  end
end
SimpleEventHook {
  name = "pharos/feed-hide",
  interests = { EventInterest { Constraint { "event.type", "=", "client-added" } } },
  execute = function (event)
    for _, feed in pairs (feeds) do show (feed, event:get_subject (), false) end
  end
}:register ()

SimpleEventHook {
  name = "pharos/private",
  after = { "linking/find-defined-target", "linking/find-filter-target", "linking/find-default-target", "linking/find-best-target", "linking/get-filter-from-target" },
  before = "linking/prepare-link",
  interests = { EventInterest { Constraint { "event.type", "=", "select-target" } } },
  execute = function (event)
    local _, _, si, props, flags, target = lutils:unwrap_select_target_event (event)
    if props ["item.node.direction"] == "output" then
      if target and is_feed (target.properties) then event:set_data ("target", nil) end
      return
    end
    if props ["media.class"] ~= "Stream/Input/Audio" or props ["node.link-group"] then return end
    local class = target and target.properties ["media.class"] or ""
    local name = props ["pharos.replay"] == "true" and "replay" or "capture"
    local feed = feeds [name]
    if class == "Stream/Output/Audio" then
      if restricted (feed) and not may_hear (feed, target:get_associated_proxy ("node")) then
        event:set_data ("target", nil)
      end
      return
    end
    if not restricted (feed) or not (class:find ("^Audio/Sink") or props ["stream.capture.sink"] == "true") then
      feed.users [si.id] = nil
      return
    end
    feed.users [si.id] = true
    if not feed.node then open_feed (feed, name) end
    local into = item_of (feed)
    if flags.peer_id and (not into or flags.peer_id ~= into.id) then
      -- some recordings do not want to be moved; what they hear now has to end all the same
      local link = lutils.lookupLink (si.id, flags.peer_id)
      if link then link:remove () end
      flags.peer_id, flags.was_handled = nil, nil
    end
    if into then
      show (feed, client_of (si:get_associated_proxy ("node")), true)
      flags.can_passthrough = false
      event:set_data ("target", into)
    else
      event:stop_processing ()                         -- once the feed is there, all are asked again
    end
  end
}:register ()
SimpleEventHook {
  name = "pharos/feed-ready",
  before = "linking/rescan-trigger",
  interests = {
    EventInterest {
      Constraint { "event.type", "=", "session-item-added" }, Constraint { "event.session-item.interface", "=", "linkable" },
      Constraint { "node.name", "c", "pharos-capture", "pharos-replay" },
    },
  },
  execute = function (event)
    for _, feed in pairs (feeds) do fill (feed) end
    event:get_source ():call ("schedule-rescan", "linking")
  end
}:register ()
SimpleEventHook {
  name = "pharos/feed-fill",
  interests = {
    EventInterest { Constraint { "event.type", "=", "node-state-changed" }, Constraint { "media.class", "=", "Stream/Output/Audio" } },
  },
  execute = function ()
    for _, feed in pairs (feeds) do fill (feed) end
  end
}:register ()
SimpleEventHook {
  name = "pharos/feed-leave",
  after = "linking/linkable-removed",
  interests = {
    EventInterest { Constraint { "event.type", "=", "session-item-removed" }, Constraint { "event.session-item.interface", "=", "linkable" } },
  },
  execute = function (event)
    local id = event:get_subject ().id
    for _, feed in pairs (feeds) do
      feed.links [id], feed.users [id] = nil, nil
      close_feed (feed)
    end
  end
}:register ()
-- Some programs link themselves to an app or to the monitor of a device; only what cannot carry a private app is left.
function forbid (link)
  if #(private.apps or {}) == 0 or link.properties ["client.id"] == tostring (Core.get_own_bound_id ()) then return end
  local node = cutils.get_object_manager ("node"):lookup { Constraint { "bound-id", "=", link.properties ["link.output.node"], type = "gobject" } }
  local class = node and node.properties ["media.class"] or ""
  if class:find ("^Audio/Sink") and not is_feed (node.properties)
      or class:find ("^Stream/Output/Audio") and (not owner (node) or carries (node) or known (node, private.apps)) then
    link:request_destroy ()
  end
end
SimpleEventHook {
  name = "pharos/foreign-link",
  interests = { EventInterest { Constraint { "event.type", "=", "link-added" } } },
  execute = function (event) forbid (event:get_subject ()) end
}:register ()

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
SimpleEventHook {
  name = "pharos/recorders",
  interests = {
    EventInterest {
      Constraint { "event.type", "c", "node-removed", "node-state-changed" },
      Constraint { "media.class", "matches", "Stream/Input/*" },
    },
    -- what a picture comes from is known only once it is linked, and that may be later
    EventInterest { Constraint { "event.type", "=", "link-added" } },
  },
  execute = tell_recorders
}:register ()

-- devices of linked computers, see connect/share.c
function is_lent (name) return name:find ("^connect%.") ~= nil end
function own_camera ()
  local best, most
  for node in cutils.get_object_manager ("node"):iterate { Constraint { "media.class", "=", "Video/Source" } } do
    local rank = tonumber (node.properties ["priority.session"]) or 0
    if not is_lent (node.properties ["node.name"]) and (not most or rank > most) then best, most = node.properties ["node.name"], rank end
  end
  return best
end
function own_device (type)
  for _, d in ipairs (order [type]) do if here [type][d.name] and not is_lent (d.name) then return d.name end end
end

-- the device chosen for the app, while it is connected; else the stream goes where all others go
SimpleEventHook {
  name = "pharos/device",
  before = "linking/find-defined-target",
  interests = { EventInterest { Constraint { "event.type", "=", "select-target" } } },
  execute = function (event)
    local _, om, si, props, flags, target = lutils:unwrap_select_target_event (event)
    local node = si:get_associated_proxy ("node")
    local id, side = owner (node)
    local device = not target and id and apps [id] and apps [id][side] and apps [id][side].device
    if node.properties ["pharos.connect"] then
      -- what linked computers play here and hear from here: always the best device of our own, or it would go round and round
      if props ["media.class"] == "Stream/Input/Video" then
        device = own_camera ()
      else
        device = own_device (SIDES [props ["media.class"]] == "out" and "audio.sink" or "audio.source")
      end
      if not device then
        event:stop_processing ()
        return
      end
    end
    -- the microphone of Replay Buffer brings its own order along
    for name in (node.properties ["pharos.order"] or ""):gmatch ("[^,]+") do
      device = device or here ["audio.source"][name] and name
    end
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
-- and until the chosen device goes; then the first one in the order is next. The devices of a computer that has linked
-- this one take over at once, and when they go, what was chosen before comes back.
left = {}                                            -- what the leading computer took the place of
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
    local now, changed, new, leader = {}, false, nil, nil
    for _, node in ipairs (nodes and nodes:parse () or {}) do
      local name = node ["node.name"]
      if node ["media.class"] == CLASSES [type] and not is_feed (node) then
        now [name] = true
        if not place (devices, name) then remember (devices, node) end
        if not here [type][name] then
          changed = true
          if not before [name] then new = new or {}; new [name] = true end
          before [name] = nil
          if node ["pharos.leads"] == "true" then leader = name end
        end
      end
    end
    -- one of another computer may also be left over from the last time this one was on
    local gone = chosen and not now [chosen] and (here [type][chosen] or is_lent (chosen))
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
    if leader then
      if chosen and not is_lent (chosen) then left [type] = chosen end
      metadata:set (0, key, "Spa:String:JSON", Json.Object { ["name"] = leader }:to_string ())
    elseif gone and now [left [type]] then
      metadata:set (0, key, "Spa:String:JSON", Json.Object { ["name"] = left [type] }:to_string ())
      left [type] = nil
    elseif gone or (new and new [top] and now [chosen] and first < place (devices, chosen)) then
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
  publish ("private", kept ["private"] or "{}")
  publish ("audio.sink", list_of (order ["audio.sink"]))
  publish ("audio.source", list_of (order ["audio.source"]))
  tell_here ()
  tell_streams ()
  tell_recorders ()
  board:connect ("changed", function (_, _, key, _, value)
    if not value or value == kept [key] or (key ~= "apps" and key ~= "private" and not order [key]) then return end
    if key == "apps" then
      apps = read (value)
      for node in streams () do set_volume (node) end
      Plugin.find ("standard-event-source"):call ("schedule-rescan", "linking")
    elseif key == "private" then
      private = read (value)
      for _, feed in pairs (feeds) do fill (feed) end
      for link in cutils.get_object_manager ("link"):iterate () do forbid (link) end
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
