/**
 * v0.24: VRM 3D 形象 IPC — 列出模型库 / 解析路径 / 对话框选择 / 批量导入 / 打开目录。
 */
import { dialog, shell, type BrowserWindow } from 'electron'
import {
  vrmImportPaths,
  vrmList,
  vrmPick,
  vrmResolve,
  vrmRevealDir,
} from '@shared/channels/vrm'
import { handleInvoke } from './channel-helpers'
import {
  importVrmFile,
  importVrmPaths,
  listVrmModels,
  resolveVrmModel,
  vrmModelsDir,
} from '../services/vrm-library'

export function registerVrmIpc(getWindow: () => BrowserWindow | null): void {
  handleInvoke(vrmList, () => listVrmModels())

  handleInvoke(vrmResolve, (modelPath) =>
    resolveVrmModel(typeof modelPath === 'string' ? modelPath : ''),
  )

  handleInvoke(vrmPick, async () => {
    const win = getWindow()
    const r = await dialog.showOpenDialog(win as BrowserWindow, {
      title: '选择 VRM 3D 模型',
      properties: ['openFile'],
      filters: [{ name: 'VRM 模型', extensions: ['vrm'] }],
    })
    if (r.canceled || !r.filePaths[0]) return { ok: false as const, canceled: true }
    return importVrmFile(r.filePaths[0])
  })

  handleInvoke(vrmImportPaths, (paths) =>
    importVrmPaths(
      Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [],
    ),
  )

  handleInvoke(vrmRevealDir, async () => {
    const dir = vrmModelsDir()
    await shell.openPath(dir)
    return dir
  })
}
