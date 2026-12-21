export const routes = {
	signup: '/signup',
	login: '/login',
	forgotPassword: '/forgot-password',
	resetPassword: '/reset-password',
	home: '/',
	userProfile: '/profile',
	tracker: '/tracker',
	trackerProject: (projectId: string) => `/tracker/${projectId}`,
}
