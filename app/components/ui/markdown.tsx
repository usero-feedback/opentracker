import { createContext, useContext, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '~/lib/utils'
import { parseTasks } from '~/utils/tasks'

interface MarkdownProps {
	children: string
	className?: string
	/** GitHub flavour: task lists render as checkboxes, plus tables and strikethrough */
	gfm?: boolean
	/** Makes task checkboxes tickable; the line is the zero-based line of the task in children */
	onToggleTask?: (line: number, done: boolean) => void
}

const TaskToggleContext = createContext<MarkdownProps['onToggleTask']>(undefined)
const TaskLinesContext = createContext<ReadonlySet<number>>(new Set())
const TaskLineContext = createContext<number | null>(null)

function TaskCheckbox({ checked }: { checked: boolean }) {
	const onToggle = useContext(TaskToggleContext)
	const taskLines = useContext(TaskLinesContext)
	const line = useContext(TaskLineContext)
	// Only lines parseTasks counts and setTaskDone can tick get a checkbox; others (1. [ ], > - [ ]) stay as typed
	if (line === null || !taskLines.has(line)) return <span>{checked ? '[x]' : '[ ]'}</span>
	return (
		<input
			type='checkbox'
			checked={checked}
			disabled={!onToggle}
			onChange={e => onToggle?.(line, e.target.checked)}
			onClick={e => e.stopPropagation()}
			className='mr-2 h-4 w-4 align-[-3px] accent-emerald-500 cursor-pointer disabled:cursor-default'
		/>
	)
}

const taskComponents: Components = {
	li: ({ node, className, children, ...props }) => {
		const line = node?.position?.start.line
		const li = (
			<li className={className} {...props}>
				{children}
			</li>
		)
		if (!className?.includes('task-list-item') || line === undefined) return li
		return <TaskLineContext.Provider value={line - 1}>{li}</TaskLineContext.Provider>
	},
	input: ({ node, type, checked, ...props }) =>
		type === 'checkbox' ? <TaskCheckbox checked={checked === true} /> : <input type={type} checked={checked} {...props} />,
}

export function Markdown({ children, className, gfm, onToggleTask }: MarkdownProps) {
	const taskLines = useMemo(() => new Set(parseTasks(children).map(t => t.line)), [children])
	return (
		<div
			className={cn(
				'prose prose-sm prose-invert max-w-none break-words',
				// Headings
				'prose-headings:text-slate-200 prose-headings:font-semibold prose-headings:mt-4 prose-headings:mb-2',
				'prose-h1:text-lg prose-h2:text-base prose-h3:text-sm',
				// Paragraphs
				'prose-p:text-slate-300 prose-p:my-2 prose-p:leading-relaxed',
				// Lists
				'prose-ul:my-2 prose-ol:my-2 prose-li:text-slate-300 prose-li:my-0.5',
				// Task lists sit flush, the checkbox replaces the bullet
				'[&_.contains-task-list]:list-none [&_.contains-task-list]:pl-0 [&_.contains-task-list_.contains-task-list]:pl-6 [&_.task-list-item]:pl-0',
				// Links
				'prose-a:text-blue-400 prose-a:no-underline hover:prose-a:underline',
				// Code
				'prose-code:text-slate-200 prose-code:bg-slate-700 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:text-xs prose-code:before:content-none prose-code:after:content-none',
				'prose-pre:bg-slate-900 prose-pre:border prose-pre:border-slate-700 prose-pre:rounded prose-pre:p-3',
				// Blockquotes
				'prose-blockquote:border-l-2 prose-blockquote:border-slate-500 prose-blockquote:pl-3 prose-blockquote:italic prose-blockquote:text-slate-400 prose-blockquote:my-2',
				// Strong/Bold
				'prose-strong:text-slate-200 prose-strong:font-semibold',
				// Horizontal rule
				'prose-hr:border-slate-700 prose-hr:my-4',
				className,
			)}
		>
			{gfm ? (
				<TaskToggleContext.Provider value={onToggleTask}>
					<TaskLinesContext.Provider value={taskLines}>
						<ReactMarkdown remarkPlugins={[remarkGfm]} components={taskComponents}>
							{children}
						</ReactMarkdown>
					</TaskLinesContext.Provider>
				</TaskToggleContext.Provider>
			) : (
				<ReactMarkdown>{children}</ReactMarkdown>
			)}
		</div>
	)
}
