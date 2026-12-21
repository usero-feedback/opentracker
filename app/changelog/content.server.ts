import markdown from './changelog.md?raw'
import { parseChangelog, type ChangelogDay } from './changelog'

export const changelogDays = (): ChangelogDay[] => parseChangelog(markdown)
