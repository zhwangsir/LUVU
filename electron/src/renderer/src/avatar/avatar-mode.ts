/**
 * v0.24: 形象模式切换 —— 同一灵魂在 2D Live2D 与 3D VRM 舞台之间切换。
 *
 * 真源是 active 灵魂的 identity.yaml 的 `avatar.type`（saveAvatar 写回 → soul:changed → cfg.reloadSoul，
 * App.vue 根据 avatarMode 切舞台）。切换只改形象类型，灵魂、记忆、音色、对话历史全部不变。
 * 同时把 avatar_type / vrm_model_path 同步到 active 角色的 character.json，供多 VRM 同框读取。
 */
import type { AvatarType } from '@shared/avatar'
import { normalizeAvatarType, normalizeVrmModelPath } from '@shared/avatar'
import { useConfigStore } from '../infra/stores/config'
import { useCharacterStore } from '../infra/stores/character'

/** 当前 active 灵魂的形象类型（缺省 live2d） */
export function currentAvatarType(): AvatarType {
  const cfg = useConfigStore()
  return normalizeAvatarType(cfg.soul?.avatar.type)
}

/** 把形象类型 / VRM 路径同步到当前 active 角色的元数据（无 active 角色时跳过；失败只告警） */
export async function syncAvatarToActiveCharacter(
  avatarType: AvatarType,
  vrmModelPath: string,
): Promise<void> {
  const character = useCharacterStore()
  const id = character.active?.id
  if (!id) return
  try {
    const r = await window.api.characters.update({
      id,
      patch: {
        avatar_type: normalizeAvatarType(avatarType),
        vrm_model_path: normalizeVrmModelPath(vrmModelPath),
      },
    })
    if (r.ok) await character.refresh()
  } catch (e) {
    console.warn('[avatar-mode] sync character avatar fields failed', e)
  }
}

/** 切换当前灵魂的 2D / 3D 形象；返回是否写盘成功（失败时调用方给 toast） */
export async function switchAvatarType(type: AvatarType): Promise<boolean> {
  const cfg = useConfigStore()
  const next = normalizeAvatarType(type)
  const ok = await cfg.saveAvatar({ type: next })
  if (!ok) return false
  await syncAvatarToActiveCharacter(next, cfg.soul?.avatar.vrm_model_path ?? '')
  return true
}
