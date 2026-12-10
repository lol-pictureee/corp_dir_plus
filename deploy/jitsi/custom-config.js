// The upstream template assumes HTTPS even on the Docker Desktop HTTP loopback.
const corporateXMPP = new URL('/xmpp-websocket', window.location.origin);
corporateXMPP.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
config.websocket = corporateXMPP.href;
config.bosh = '/http-bind';
config.prejoinConfig.hideDisplayName = true;
