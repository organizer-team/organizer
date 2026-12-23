/** Static placeholder data until step 2 loads the real space and user from the API. */
export const placeholderSpace = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Family',
  role: 'Owner',
  memberCount: 4,
} as const;

export const placeholderUser = {
  name: 'Alex Morgan',
  initials: 'AM',
} as const;
