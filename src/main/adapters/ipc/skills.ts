import { dialog, shell } from 'electron'
import type { SkillEntry, SkillInput } from '../../../shared/skills/types'
import type { SkillMergeRequest } from '../../../shared/skills/merge'
import { userSkillDir } from '../../modules/skills/service'
import {
  previewSkillDirectory,
  exportSkillDirectory,
  coreText,
  compareSkill,
  mergeSkill,
  createSkill,
  deleteSkill,
  duplicateSkill,
  getConfig,
  getSkill,
  importSkillFile,
  setConfig,
  skillFilePath,
  updateSkill,
} from '../../modules/skills/service'
import type { IpcContext } from './context'
import { handle } from './handle'

export function registerSkillsIpc(context: IpcContext): void {
  function publishSkills<T>(result: T): T {
    context.send('skills:changed', null)
    return result
  }
  /* ---------- Skill ---------- */
  handle('skills:list', () => {
    return getConfig()
  })

  handle('skills:get', (_e, id: string) => {
    return getSkill(id)
  })

  handle('skills:compare', (_event, personalId: string, builtinId?: string) =>
    compareSkill(personalId, builtinId),
  )
  handle('skills:merge', (_event, request: SkillMergeRequest) => publishSkills(mergeSkill(request)))

  handle('skills:core', () => {
    return coreText()
  })

  handle('skills:setConfig', (_e, entries: SkillEntry[]) => {
    return publishSkills(setConfig(entries))
  })

  handle('skills:create', (_e, input: SkillInput) => {
    return publishSkills(createSkill(input))
  })

  handle('skills:update', (_e, id: string, patch: Partial<SkillInput>) => {
    return publishSkills(updateSkill(id, patch))
  })

  handle('skills:delete', (_e, id: string) => {
    deleteSkill(id)
    context.send('skills:changed', null)
  })

  handle('skills:duplicate', (_e, id: string) => {
    return publishSkills(duplicateSkill(id))
  })

  handle('skills:import-directory', async () => {
    const result = await dialog.showOpenDialog(context.getWindow()!, {
      title: '选择单份 Skill 的文件夹（根目录包含 SKILL.md）',
      properties: ['openDirectory'],
    })
    return result.canceled ? null : previewSkillDirectory(result.filePaths[0])
  })

  handle('skills:export', async (_event, id: string) => {
    const result = await dialog.showOpenDialog(context.getWindow()!, {
      title: '选择导出位置（创建独立 Skill 文件夹）',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : exportSkillDirectory(id, result.filePaths[0])
  })

  handle('skills:import', async () => {
    const win = context.getWindow()

    const openDialogResult = await dialog.showOpenDialog(win!, {
      title: '导入 Skill',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      properties: ['openFile', 'multiSelections'],
    })
    if (openDialogResult.canceled) {
      return { imported: [], errors: [] }
    }
    const imported: string[] = []
    const errors: string[] = []
    for (const path of openDialogResult.filePaths) {
      try {
        imported.push(importSkillFile(path).name)
      } catch (error) {
        errors.push(`${path}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (imported.length) {
      context.send('skills:changed', null)
    }
    return { imported, errors }
  })

  handle('skills:reveal', (_e, id?: string) => {
    const path = id ? skillFilePath(id) : null
    if (path) {
      shell.showItemInFolder(path)
    } else {
      shell.openPath(userSkillDir()).catch((error) => console.error(error))
    }
  })
}
