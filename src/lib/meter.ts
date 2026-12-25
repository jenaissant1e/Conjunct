/** What the developer overlay shows about the message list: messages on the page, of how many. */
export const windows = new Map<string, { built: number; all: number }>()
export const noteWindow = (id: string, built: number, all: number) => { if (all) windows.set(id, { built, all }); else windows.delete(id) }
