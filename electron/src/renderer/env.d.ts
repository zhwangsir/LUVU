/// <reference types="vite/client" />

import type { LuvuApi } from '../shared/api'
import type { VrmDebugHandle } from '../shared/vrm'

declare global {
  interface Window {
    api: LuvuApi
    /** v0.24: VRM 3D 舞台调试/验收句柄（VRMStage 挂载期间存在，只读状态 + 注入总线事件） */
    __luvuVrm?: VrmDebugHandle
    /** Safari / 旧版 Chromium 的 AudioContext 前缀实现 */
    webkitAudioContext?: typeof AudioContext
  }

  interface File {
    /** Electron renderer 在 contextIsolation=false 时附加的文件系统路径 */
    readonly path?: string
  }
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const component: DefineComponent<{}, {}, any>
  export default component
}
