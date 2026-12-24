// i18n group (en) — unit `notificationPrefs`: personal do-not-disturb (DND) and daily digest preferences.
//
// Window and manual DND time formats are closed on the backend (`HH:mm` / ISO 8601);
// the frontend only displays and submits them and does not maintain a second vocabulary.

export default {
  'notificationPrefs.title': 'Do-not-disturb & digest preferences',
  'notificationPrefs.dndEnabled': 'Daily quiet hours',
  'notificationPrefs.dndEnabledHint': 'Non-critical notifications are held back during quiet hours',
  'notificationPrefs.dndStart': 'Start',
  'notificationPrefs.dndEnd': 'End',
  'notificationPrefs.timezone': 'Timezone',
  'notificationPrefs.manualDnd': 'Mute until',
  'notificationPrefs.manualDndPlaceholder': 'Pick an expiry time (optional)',
  'notificationPrefs.manualActive': 'DND active',
  'notificationPrefs.clearManual': 'Turn off DND now',
  'notificationPrefs.allowCritical': 'Allow critical notifications',
  'notificationPrefs.allowCriticalHint': 'Critical notifications are delivered instantly even during DND',
  'notificationPrefs.digestEnabled': 'Daily digest',
  'notificationPrefs.save': 'Save preferences',
  'notificationPrefs.saved': 'Preferences saved',
  'notificationPrefs.manualCleared': 'Manual DND has been cleared',
  'notificationPrefs.lastDigestAt': 'Last digest: {{time}}',
};
