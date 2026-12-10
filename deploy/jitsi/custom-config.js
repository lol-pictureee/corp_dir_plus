// The upstream template assumes HTTPS even on the Docker Desktop HTTP loopback.
const corporateXMPP = new URL('/xmpp-websocket', window.location.origin);
corporateXMPP.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
config.websocket = corporateXMPP.href;
config.bosh = '/http-bind';
config.prejoinConfig.hideDisplayName = true;
if (config.recordingService?.enabled) {
    config.recordings = { ...config.recordings, showPrejoinWarning: true };
    // Keep Record in the native toolbar, including at the narrower embedded widths.
    config.mainToolbarButtons = [
        ['microphone', 'camera', 'desktop', 'chat', 'recording', 'participants-pane', 'raisehand', 'tileview', 'overflowmenu', 'hangup'],
        ['microphone', 'camera', 'desktop', 'chat', 'recording', 'participants-pane', 'raisehand', 'overflowmenu', 'hangup'],
        ['microphone', 'camera', 'desktop', 'chat', 'recording', 'participants-pane', 'overflowmenu', 'hangup'],
        ['microphone', 'camera', 'desktop', 'chat', 'recording', 'overflowmenu', 'hangup'],
        ['microphone', 'camera', 'desktop', 'recording', 'overflowmenu', 'hangup'],
        ['microphone', 'camera', 'recording', 'overflowmenu', 'hangup'],
        ['microphone', 'recording', 'overflowmenu', 'hangup'],
        ['microphone', 'recording', 'hangup'],
    ];
}
