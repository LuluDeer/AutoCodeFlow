// i18n group (en) — unit `skillRecommend`: team skill recommendations and installed-skill upgrade alerts.
//
// Recommendation reason codes are a closed enum on the backend; the frontend only maps
// them for display and does not maintain a second vocabulary.

export default {
  'skillRecommend.recommendationTitle': 'Team recommendations',
  'skillRecommend.recommendationEmpty': 'No team recommendations for you yet',
  'skillRecommend.upgradeTitle': 'Upgradable skills',
  'skillRecommend.upgradeEmpty': 'All installed skills are up to date',
  'skillRecommend.checkUpgrades': 'Check and send upgrade alerts',
  'skillRecommend.goToHub': 'Go to skill hub',
  'skillRecommend.rating': 'Rating {{avg}} ({{count}} reviews)',
  'skillRecommend.teamInstalls': 'Installed by {{count}} team members',
  'skillRecommend.teamFavorites': 'Favorited by {{count}} team members',
  'skillRecommend.checkDone': 'Checked {{checked}} upgradable skills, sent {{notified}} new alerts',
  'skillRecommend.currentVersion': 'Current v{{version}}',
  'skillRecommend.latestVersion': 'Latest v{{version}}',

  'skillRecommend.reason.team_used_not_installed': 'Used by team',
  'skillRecommend.reason.highly_rated': 'Highly rated',
  'skillRecommend.reason.team_popular': 'Team popular',
};
