import { useEffect, useMemo, useState } from 'react'
import type { ExecutionModelOption } from '@shared/types'
import type { SearchableSelectOption } from '../ui/searchable-select'
import { api } from '../../lib/api'
import { formatExecutionModelProviderLabel } from '../../lib/utils'
import type { CustomAgentDetailPanelProps } from './custom-agent-detail-panel-shared'

const mapModelOptions = (
  models: ExecutionModelOption[],
  runtimeLabel: string,
): SearchableSelectOption[] => {
  return models.map((model) => ({
    value: model.id,
    label: model.id,
    description: model.isDefault
      ? `${resolveModelSourceLabel(model, runtimeLabel)} · 默认模型`
      : resolveModelSourceLabel(model, runtimeLabel),
    keywords: [model.id, model.label, model.modelId, model.providerId, formatExecutionModelProviderLabel(model), model.profileName, runtimeLabel],
  }))
}

const resolveModelSourceLabel = (model: ExecutionModelOption, runtimeLabel: string) => {
  if (model.source === 'catalog') {
    return model.profileName ? `模型库 · ${model.profileName}` : '模型库'
  }

  if (model.source === 'runtime') {
    return `${runtimeLabel} 运行时 · ${formatExecutionModelProviderLabel(model)}`
  }

  return `${runtimeLabel} 内置目录`
}

const dedupeModelOptions = (options: SearchableSelectOption[]) => {
  const seen = new Set<string>()
  return options.filter((option) => {
    if (seen.has(option.value)) {
      return false
    }
    seen.add(option.value)
    return true
  })
}

const prependCurrentModelOption = (options: SearchableSelectOption[], currentModel: string) => {
  const normalized = currentModel.trim()
  if (!normalized || options.some((option) => option.value === normalized)) {
    return options
  }

  return [
    {
      value: normalized,
      label: normalized,
      description: '当前已保存值',
      keywords: [normalized],
    },
    ...options,
  ]
}

const prependEmptyModelOption = (options: SearchableSelectOption[], label: string, description: string) => {
  return [
    {
      value: '',
      label,
      description,
      keywords: [label, description],
    },
    ...options,
  ]
}

export const useCustomAgentDetailState = ({
  draft,
  state,
}: Pick<CustomAgentDetailPanelProps, 'draft' | 'state'>) => {
  const [openCodeModelOptions, setOpenCodeModelOptions] = useState<SearchableSelectOption[]>([])
  const [codexModelOptions, setCodexModelOptions] = useState<SearchableSelectOption[]>([])
  const [claudeCodeModelOptions, setClaudeCodeModelOptions] = useState<SearchableSelectOption[]>([])
  const [piModelOptions, setPiModelOptions] = useState<SearchableSelectOption[]>([])
  const [openCodeDefaultModel, setOpenCodeDefaultModel] = useState('')
  const [piDefaultModel, setPiDefaultModel] = useState('')
  const [modelLoading, setModelLoading] = useState(false)
  const [modelLoadError, setModelLoadError] = useState('')
  const [modelOptionsEmpty, setModelOptionsEmpty] = useState(false)

  useEffect(() => {
    let cancelled = false

    const shouldLoadOpenCode = draft.preferredRuntime === 'OpenCode'
    const shouldLoadCodex = draft.preferredRuntime === 'Codex'
    const shouldLoadClaudeCode = draft.preferredRuntime === 'ClaudeCode'
    const shouldLoadPi = draft.preferredRuntime === 'Pi'

    if (!shouldLoadOpenCode && !shouldLoadCodex && !shouldLoadClaudeCode && !shouldLoadPi) {
      return
    }

    setModelLoading(true)
    setModelLoadError('')
    let firstError = ''
    const recordError = (error: unknown) => {
      if (!firstError) {
        firstError = error instanceof Error ? error.message : String(error)
      }
      return null
    }

    void Promise.all([
      shouldLoadOpenCode
        ? api.listAgentModels('OpenCode').catch((error) => {
            recordError(error)
            return api.listModels().catch(recordError)
          })
        : Promise.resolve(null),
      shouldLoadCodex ? api.listAgentModels('Codex').catch(recordError) : Promise.resolve(null),
      shouldLoadClaudeCode ? api.listAgentModels('ClaudeCode').catch(recordError) : Promise.resolve(null),
      shouldLoadPi ? api.listAgentModels('Pi').catch(recordError) : Promise.resolve(null),
    ])
      .then(([openCodeResponse, codexResponse, claudeCodeResponse, piResponse]) => {
        if (cancelled) {
          return
        }

        let scopedModels: ExecutionModelOption[] = []
        if (shouldLoadOpenCode) {
          scopedModels = openCodeResponse?.models ?? []
          setOpenCodeModelOptions(mapModelOptions(scopedModels, 'OpenCode'))
          setOpenCodeDefaultModel(openCodeResponse?.defaultModel ?? '')
        }

        if (shouldLoadCodex) {
          scopedModels = codexResponse?.models ?? []
          setCodexModelOptions(mapModelOptions(scopedModels, 'Codex'))
        }

        if (shouldLoadClaudeCode) {
          scopedModels = claudeCodeResponse?.models ?? []
          setClaudeCodeModelOptions(mapModelOptions(scopedModels, 'Claude Code'))
        }

        if (shouldLoadPi) {
          scopedModels = piResponse?.models ?? []
          setPiModelOptions(mapModelOptions(scopedModels, 'Pi'))
          setPiDefaultModel(piResponse?.defaultModel ?? '')
        }

        setModelOptionsEmpty(scopedModels.length === 0)
        setModelLoadError(firstError && scopedModels.length === 0 ? firstError : '')
      })
      .finally(() => {
        if (!cancelled) {
          setModelLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [draft.preferredRuntime])

  const preferredModelOptions = useMemo(() => {
    const openCodeFallbackDefaultModel = openCodeDefaultModel || state.config.agentSettings.OpenCode.defaultModel
    const piFallbackDefaultModel = piDefaultModel || state.config.agentSettings.Pi.defaultModel
    const emptyLabel = draft.preferredRuntime === 'Codex'
      ? `留空，使用 Codex 默认模型${state.config.agentSettings.Codex.defaultModel ? `（${state.config.agentSettings.Codex.defaultModel}）` : ''}`
      : draft.preferredRuntime === 'ClaudeCode'
        ? `留空，使用 Claude Code 默认模型${state.config.agentSettings.ClaudeCode.defaultModel ? `（${state.config.agentSettings.ClaudeCode.defaultModel}）` : ''}`
        : draft.preferredRuntime === 'Pi'
          ? `留空，使用 Pi 默认模型${piFallbackDefaultModel ? `（${piFallbackDefaultModel}）` : ''}`
          : `留空，使用 OpenCode 默认模型${openCodeFallbackDefaultModel ? `（${openCodeFallbackDefaultModel}）` : ''}`
    const emptyDescription = draft.preferredRuntime === 'Pi'
      ? '不固定模型，交给 Pi 默认模型或当前绑定的模型 Profile。'
      : '不固定模型，交给对应执行端默认配置。'

    const runtimeScopedOptions = draft.preferredRuntime === 'Codex'
      ? codexModelOptions
      : draft.preferredRuntime === 'ClaudeCode'
        ? claudeCodeModelOptions
        : draft.preferredRuntime === 'OpenCode'
          ? openCodeModelOptions
          : piModelOptions

    return prependEmptyModelOption(
      prependCurrentModelOption(runtimeScopedOptions, draft.preferredModel),
      emptyLabel,
      emptyDescription,
    )
  }, [
    draft.preferredModel,
    draft.preferredRuntime,
    openCodeDefaultModel,
    openCodeModelOptions,
    piDefaultModel,
    piModelOptions,
    codexModelOptions,
    claudeCodeModelOptions,
    state.config.agentSettings.ClaudeCode.defaultModel,
    state.config.agentSettings.Codex.defaultModel,
    state.config.agentSettings.OpenCode.defaultModel,
    state.config.agentSettings.Pi.defaultModel,
  ])

  return {
    preferredModelOptions,
    modelLoading,
    modelLoadError,
    modelOptionsEmpty,
  }
}
