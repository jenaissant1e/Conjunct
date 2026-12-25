import { isTauri } from '@tauri-apps/api/core'
import { useStore } from '../lib/store'
/** Windows' own folder picker; the chosen folder becomes the open project. True when one was opened. */
export const chooseFolder = async () => !!(await useStore.getState().guard(async () => {
  if (!isTauri()) throw new Error('Choosing a folder needs the desktop app.')
  const { open } = await import('@tauri-apps/plugin-dialog')
  const p = await open({ directory: true, multiple: false, title: 'Choose a project folder', defaultPath: useStore.getState().project?.path })
  if (typeof p !== 'string') return false
  await useStore.getState().openProject(p); return true
}))
