import { isTauri } from '@tauri-apps/api/core'
import { open, save, type DialogFilter } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { prompt } from '../ui'
/** Windows pickers. In a plain browser (development) they ask for the path instead. */
const ask = (title: string, value = '') => prompt({ title, label: 'Full path', value, action: 'Choose' })
export const pickFolder = async (title: string) => (isTauri() ? ((await open({ directory: true, title })) as string | null) : ask(title))
export const pickFile = async (title: string, filters?: DialogFilter[]) => (isTauri() ? ((await open({ title, filters })) as string | null) : ask(title))
export const pickSave = async (title: string, defaultPath: string, filters?: DialogFilter[]) => (isTauri() ? save({ title, defaultPath, filters }) : ask(title, defaultPath))
export const openOutside = async (url: string) => { if (isTauri()) await openUrl(url); else window.open(url, '_blank', 'noopener') }
