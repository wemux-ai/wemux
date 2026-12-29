// [INPUT]: expo-audio SDK 57 module (AudioModule.AudioRecorder, RecordingPresets, permissions, audio mode)
// [OUTPUT]: iOS meeting-recording adapter (permission, audio mode, start/state/stop+release)
// [POS]: Native recording adapter isolated from expo imports so Node tests can drive it with mocks

import type * as ExpoAudio from 'expo-audio'

export type IosAudioModule = typeof ExpoAudio
export type IosAudioRecorder = ExpoAudio.AudioRecorder

export type IosRecordingState = {
  isRecording: boolean
  durationMillis: number
  uri: string | null
}

export const requestIosRecordingPermission = (audio: IosAudioModule) =>
  audio.requestRecordingPermissionsAsync()

export const setIosAudioMode = (
  audio: IosAudioModule,
  mode: Parameters<IosAudioModule['setAudioModeAsync']>[0],
) => audio.setAudioModeAsync(mode)

const buildIosRecordingOptions = (audio: IosAudioModule) => {
  const preset = audio.RecordingPresets.HIGH_QUALITY
  return {
    extension: preset.extension,
    sampleRate: preset.sampleRate,
    numberOfChannels: preset.numberOfChannels,
    bitRate: preset.bitRate,
    ...preset.ios,
  }
}

export const startIosAudioRecording = async (audio: IosAudioModule): Promise<IosAudioRecorder> => {
  const recorder = new audio.AudioModule.AudioRecorder(buildIosRecordingOptions(audio))
  await recorder.prepareToRecordAsync()
  recorder.record()
  return recorder
}

export const getIosAudioRecordingState = (recorder: IosAudioRecorder): IosRecordingState => {
  const status = recorder.getStatus()
  return {
    isRecording: status.isRecording,
    durationMillis: status.durationMillis ?? 0,
    uri: recorder.uri ?? status.url ?? null,
  }
}

export const stopIosAudioRecorder = async (recorder: IosAudioRecorder): Promise<void> => {
  await recorder.stop()
  recorder.release()
}
