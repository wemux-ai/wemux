// [INPUT]: 公开 FAQ 内容
// [OUTPUT]: FAQ 数据与结构化数据输入
// [POS]: 营销 FAQ 单一数据源（web / SSR / JSON-LD 共用）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type MarketingFaqItem = {
  answer: string
  question: string
}

export const marketingFaqItems = [
  {
    answer: 'No. Wemux does not try to replace your existing models or agent runtimes. It gives teams a control surface to route work into real repositories and real workstations, then bring back logs, branches, commits, and reviewable results.',
    question: 'Is Wemux just another AI chat tool?',
  },
  {
    answer: 'Teams using AI coding in production usually hit the same last-mile issues: tasks stay in chats, the wrong machine owns the environment, Git identity becomes messy, and nobody can review what actually happened. Wemux is built for that execution layer.',
    question: 'Who is Wemux for?',
  },
  {
    answer: 'Workers can run on local Macs, Linux boxes, shared office machines, or cloud VMs. The point is not where the agent thinks. The point is where the work can safely execute with the right repository, environment, and permissions.',
    question: 'Where do workers run?',
  },
  {
    answer: 'Wemux keeps humans in charge. Agents can execute, retry, and report, but people decide what happens next: accept work by moving the task to Done, send it back with feedback, retry a failed run, or cancel a queued remote run. It is an orchestration and delivery console, not an autonomy fantasy.',
    question: 'Does Wemux fully automate software delivery?',
  },
  {
    answer: 'Because teams need more than a text reply. They need task routing, isolated workspaces, execution logs, branch outputs, and a review path that fits real engineering workflows.',
    question: 'Why not keep everything in a chat interface?',
  },
  {
    answer: 'No. Software delivery is the first wedge, but the same control plane can run research, QA, documentation, launch checklists, and recurring operations work that needs traceable execution.',
    question: 'Is Wemux only for coding?',
  },
  {
    answer: 'Wemux can route tasks to local nodes on machines you control (Mac and Linux; Windows has limited native support, with WSL recommended), to private servers, or to official hosted cloud nodes started on demand. The Apache-2.0 community edition can also be self-hosted end to end, with an optional self-hosted cloud node runtime.',
    question: 'Where can Wemux run agents?',
  },
  {
    answer: 'Yes. Within the same user account or a shared organization workspace, Bots and Drive can transfer files between nodes: direct LAN transfer is preferred with an object-storage relay fallback, and size and SHA-256 are verified. From the unified node list you can also open a remote terminal on any online node; a stopped official cloud node can be started first.',
    question: 'Can Wemux move files and open terminals across machines?',
  },
  {
    answer: 'Yes. The Wemux community edition is available under Apache-2.0 and can be self-hosted, including the control plane, workers, and web console. Official hosted cloud nodes are an optional commercial service described on the Pricing page.',
    question: 'Is Wemux open source?',
  },
] as const satisfies readonly MarketingFaqItem[]

export function listMarketingFaqItems(): MarketingFaqItem[] {
  return marketingFaqItems.map((item) => ({ ...item }))
}
