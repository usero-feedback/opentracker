import { Toast, ToastClose, ToastDescription, ToastProvider, ToastTitle, ToastViewport } from '~/components/ui/toast'
import { useToast } from '~/hooks/use-toast'

export function Toaster() {
	const { toasts } = useToast()
	const top = toasts.at(0)

	return (
		// A new one for each message: closed by its own button, a message leaves the old one paused, and the next would never go
		<ToastProvider key={top?.id} duration={5000}>
			{toasts.map(function ({ id, title, description, action, low, ...props }) {
				return (
					<Toast key={id} place={low ? 'low' : 'top'} {...props}>
						<div className='grid gap-1'>
							{title && <ToastTitle>{title}</ToastTitle>}
							{description && <ToastDescription>{description}</ToastDescription>}
						</div>
						{action}
						{/* Unseen on a phone, where a swipe does it, it would take taps meant for the button beside it */}
						<ToastClose className={low ? 'max-sm:hidden' : undefined} />
					</Toast>
				)
			})}
			<ToastViewport className={top?.low ? 'bottom-0 top-auto' : undefined} />
		</ToastProvider>
	)
}
