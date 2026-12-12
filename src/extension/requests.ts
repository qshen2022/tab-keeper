/** What the panel may ask the background worker to do. */
export type Request =
  | { do: 'build' }
  | { do: 'refresh' }
  | { do: 'organize'; windowId: number }
  | { do: 'split'; windowId: number; groupId: number }
  | { do: 'close-duplicates'; windowId: number }
  | { do: 'undo'; windowId: number }
  | { do: 'shelve'; windowId: number; tabIds: number[] }
  | { do: 'unshelve'; windowId: number; setId: string; tabId: string | null }
  | { do: 'sign-in'; newAccount: boolean }
  | { do: 'cancel-sign-in' }
  | { do: 'sign-out' }
  | { do: 'models' };
