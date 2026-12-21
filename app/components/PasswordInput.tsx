import { Eye, EyeOff } from 'lucide-react'
import { useState, type ComponentProps } from 'react'
import { Input } from '~/components/ui/input'
import { cn } from '~/lib/utils'

export function PasswordInput({ className, ...props }: Omit<ComponentProps<typeof Input>, 'type'>) {
	const [shown, setShown] = useState(false)
	return (
		<div className='relative'>
			<Input {...props} className={cn('pr-11', className)} type={shown ? 'text' : 'password'} />
			<button
				type='button'
				onClick={() => setShown(!shown)}
				className='absolute right-3 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200'
				aria-label={shown ? 'Hide password' : 'Show password'}
			>
				{shown ? <EyeOff className='h-4 w-4' /> : <Eye className='h-4 w-4' />}
			</button>
		</div>
	)
}
