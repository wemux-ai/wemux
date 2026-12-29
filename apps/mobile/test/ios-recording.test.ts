import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getIosAudioRecordingState,
  requestIosRecordingPermission,
  setIosAudioMode,
  startIosAudioRecording,
  stopIosAudioRecorder,
  type IosAudioModule,
} from '../src/ios-recording.ts'

type MockRecorderState = {
  isRecording: boolean
  durationMillis: number
  url: string | null
}

const createMockAudio = () => {
  const calls: string[] = []
  const audioModeCalls: Array<Record<string, unknown>> = []
  let recorderOptions: Record<string, unknown> | null = null
  let recorderState: MockRecorderState = {
    isRecording: false,
    durationMillis: 0,
    url: 'file:///cache/meeting.m4a',
  }
  const recorderUri = 'file:///cache/meeting.m4a'
  let permissionGranted = true

  class MockAudioRecorder {
    constructor(options: Record<string, unknown>) {
      recorderOptions = options
      calls.push('construct')
    }

    async prepareToRecordAsync() {
      calls.push('prepare')
    }

    record() {
      calls.push('record')
      recorderState = { isRecording: true, durationMillis: 2500, url: recorderUri }
    }

    getStatus() {
      return recorderState
    }

    get uri() {
      return recorderUri
    }

    async stop() {
      calls.push('stop')
    }

    release() {
      calls.push('release')
    }
  }

  const audio = {
    RecordingPresets: {
      HIGH_QUALITY: {
        extension: '.m4a',
        sampleRate: 44100,
        numberOfChannels: 2,
        bitRate: 128000,
        android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
        ios: {
          outputFormat: 'aac ',
          audioQuality: 127,
          linearPCMBitDepth: 16,
          linearPCMIsBigEndian: false,
          linearPCMIsFloat: false,
        },
        web: { mimeType: 'audio/webm', bitsPerSecond: 128000 },
      },
    },
    AudioModule: { AudioRecorder: MockAudioRecorder },
    requestRecordingPermissionsAsync: async () => {
      calls.push('request-permission')
      return { granted: permissionGranted, status: permissionGranted ? 'granted' : 'denied' }
    },
    setAudioModeAsync: async (mode: Record<string, unknown>) => {
      calls.push('set-audio-mode')
      audioModeCalls.push(mode)
    },
  }

  return {
    audio: audio as unknown as IosAudioModule,
    calls,
    audioModeCalls,
    getRecorderOptions: () => recorderOptions,
    setPermissionGranted: (granted: boolean) => {
      permissionGranted = granted
    },
  }
}

test('iOS microphone permission delegates to expo-audio requestRecordingPermissionsAsync', async () => {
  const mock = createMockAudio()
  const granted = await requestIosRecordingPermission(mock.audio)
  assert.equal(granted.granted, true)
  assert.deepEqual(mock.calls, ['request-permission'])

  mock.setPermissionGranted(false)
  const denied = await requestIosRecordingPermission(mock.audio)
  assert.equal(denied.granted, false)
})

test('iOS audio mode forwards the recording session flags to expo-audio', async () => {
  const mock = createMockAudio()
  await setIosAudioMode(mock.audio, {
    allowsRecording: true,
    playsInSilentMode: true,
    shouldPlayInBackground: true,
  })
  assert.deepEqual(mock.audioModeCalls, [{
    allowsRecording: true,
    playsInSilentMode: true,
    shouldPlayInBackground: true,
  }])
})

test('iOS recording starts with flattened HIGH_QUALITY options before prepare and record', async () => {
  const mock = createMockAudio()
  const recorder = await startIosAudioRecording(mock.audio)

  assert.deepEqual(mock.calls, ['construct', 'prepare', 'record'])
  assert.deepEqual(mock.getRecorderOptions(), {
    extension: '.m4a',
    sampleRate: 44100,
    numberOfChannels: 2,
    bitRate: 128000,
    outputFormat: 'aac ',
    audioQuality: 127,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  })

  const state = getIosAudioRecordingState(recorder)
  assert.equal(state.isRecording, true)
  assert.equal(state.durationMillis, 2500)
  assert.equal(state.uri, 'file:///cache/meeting.m4a')
})

test('iOS recording state falls back to recorder URL and maps a missing URI to null', () => {
  const withFallbackUrl = {
    getStatus: () => ({ isRecording: true, durationMillis: 4100, url: 'file:///cache/fallback.m4a' }),
    uri: null,
  } as unknown as Parameters<typeof getIosAudioRecordingState>[0]
  assert.deepEqual(getIosAudioRecordingState(withFallbackUrl), {
    isRecording: true,
    durationMillis: 4100,
    uri: 'file:///cache/fallback.m4a',
  })

  const withoutUri = {
    getStatus: () => ({ isRecording: false, durationMillis: 0, url: null }),
    uri: null,
  } as unknown as Parameters<typeof getIosAudioRecordingState>[0]
  assert.deepEqual(getIosAudioRecordingState(withoutUri), {
    isRecording: false,
    durationMillis: 0,
    uri: null,
  })
})

test('iOS recording stop awaits stop and releases the native recorder afterwards', async () => {
  const mock = createMockAudio()
  const recorder = await startIosAudioRecording(mock.audio)
  await stopIosAudioRecorder(recorder)
  assert.deepEqual(mock.calls, ['construct', 'prepare', 'record', 'stop', 'release'])
})
