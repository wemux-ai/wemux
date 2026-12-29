window.__runHostRemoteProbe = async () => {
  const codecConfigs = {
    'h264-annexb': {
      codec: 'avc1.4d0028',
      width: 1280,
      height: 720,
      bitrate: 2_000_000,
      framerate: 30,
      avc: { format: 'annexb' },
    },
    vp8: {
      codec: 'vp8',
      width: 1280,
      height: 720,
      bitrate: 2_000_000,
      framerate: 30,
    },
    vp9: {
      codec: 'vp09.00.10.08',
      width: 1280,
      height: 720,
      bitrate: 2_000_000,
      framerate: 30,
    },
  }

  const result = {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    secureContext: window.isSecureContext === true,
    hasGetDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
    hasWebCodecs: typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function',
    hasWebRTC: typeof RTCPeerConnection === 'function',
    hasWebSocket: typeof WebSocket === 'function',
    codecs: {},
    webrtcH264: false,
  }

  for (const [name, config] of Object.entries(codecConfigs)) {
    const entry = {}
    if (typeof VideoEncoder === 'function') {
      try {
        entry.encode = Boolean((await VideoEncoder.isConfigSupported(config)).supported)
      } catch (error) {
        entry.encodeError = String(error)
      }
    } else {
      entry.encode = false
    }
    if (typeof VideoDecoder === 'function') {
      try {
        entry.decode = Boolean((await VideoDecoder.isConfigSupported({
          codec: config.codec,
          codedWidth: config.width,
          codedHeight: config.height,
        })).supported)
      } catch (error) {
        entry.decodeError = String(error)
      }
    } else {
      entry.decode = false
    }
    result.codecs[name] = entry
  }

  if (typeof RTCRtpSender?.getCapabilities === 'function') {
    try {
      result.webrtcH264 = Boolean(RTCRtpSender.getCapabilities('video')?.codecs?.some((codec) => /^H264/i.test(codec.mimeType)))
    } catch (error) {
      result.webrtcH264Error = String(error)
    }
  }

  return result
}
