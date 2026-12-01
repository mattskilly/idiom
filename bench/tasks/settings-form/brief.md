# Account settings

Build the account settings page for a project-tracking tool. The product is called "Project Tracker". Build it at `/`.

The page edits one person's account. It must hold:

- A profile section: display name, email (with a note that changing it sends a confirmation), job title (optional) and a time zone select.
- A notifications section: email digests (off / daily / weekly), and three toggles for mentions, assignments and due-date reminders.
- A security section: change password (current, new, confirm, with the rules for a valid password shown before the person types) and a list of two signed-in devices, each with a sign-out action.
- A danger zone: delete account, which asks for confirmation before anything happens.

The form must show its states on the page: a field with a validation error (for example an invalid email), a save button that shows it is saving and then shows the result, and unsaved changes that are clearly marked. Saving can be simulated in the browser. Follow DESIGN.md.
