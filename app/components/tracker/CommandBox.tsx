import type { ComponentProps } from 'react'
import { SearchBox } from './BoardSearch'
import { useCommandList, type CommandDeps } from './use-command-list'

/** The search box with its list. What is lit in the list is kept here, so moving through it draws nothing else on the board. */
export function CommandBox({
	list,
	hasList,
	...box
}: Omit<ComponentProps<typeof SearchBox>, 'command' | 'search' | 'labels'> & {
	list: CommandDeps
	/** A phone has no room for it */
	hasList: boolean
}) {
	const command = useCommandList(list, box.inputRef)
	return <SearchBox {...box} search={list.search} labels={list.labels} command={hasList ? command : null} />
}
