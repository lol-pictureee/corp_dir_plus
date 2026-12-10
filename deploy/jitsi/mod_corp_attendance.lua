local http = require "net.http"
local json = require "util.json"
local jid = require "util.jid"
local uuid = require "util.uuid"
local secret = os.getenv("CORP_ATTENDANCE_SECRET")
assert(secret and #secret >= 32, "attendance secret missing")

local endpoint = "http://backend:8080/internal/jitsi/attendance"
local rooms = setmetatable({}, { __mode = "k" })

local function send(body, attempt)
    http.request(endpoint, {
        method = "POST",
        body = body,
        headers = {
            authorization = "Bearer " .. secret,
            content_type = "application/json",
        },
    }, function(_, status)
        if status == 204 then return end
        if (not status or status == 0 or status >= 500) and attempt < 5 then
            module:add_timer(2 ^ attempt, function() send(body, attempt + 1) end)
        else
            module:log("warn", "attendance delivery failed (HTTP %s)", tostring(status))
        end
    end)
end

module:hook("muc-occupant-joined", function(event)
    local user = event.origin and event.origin.jitsi_meet_context_user
    local room = jid.node(event.room.jid)
    if not user or type(user.id) ~= "string" or not room or not room:match("^call%-") then return end
    local occupants = rooms[event.room] or {}
    rooms[event.room] = occupants
    local key = event.occupant.nick
    if not key or occupants[key] then return end
    local data = {room = room, user_id = user.id, connection_id = uuid.generate(), joined_at = os.time()}
    occupants[key] = data
    send(json.encode(data), 0)
end, -2)

module:hook("muc-occupant-left", function(event)
    local occupants = rooms[event.room]
    local key = event.occupant.nick
    local data = occupants and key and occupants[key]
    if not data then return end
    occupants[key] = nil
    data.left_at = math.max(data.joined_at, os.time())
    send(json.encode(data), 0)
end, -2)
