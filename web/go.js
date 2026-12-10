// The web version's front door: the app lives in app/ (beside core/, which its modules import). The address's
// ?demo or ?view=... goes along.
location.replace(`./app/${location.search}${location.hash}`);
