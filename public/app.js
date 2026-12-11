(function (global) {
  const { createWheel, createSoundEngine, createMotionController } = global.CR;

  const ALL_TYPES = ['movie', 'tv', 'anime_series', 'anime_movie', 'other'];
  const ALL_TIERS = ['underrated', 'essential'];
  const DAY_MS = 24 * 60 * 60 * 1000;
  const LEGACY_SESSIONS_STORAGE_KEY = 'cinema-roulette:sessions:v1';
  const PREFS_STORAGE_KEY = 'cinema-roulette:prefs:v1';
  const SUPPORTED_WATCH_REGIONS = ['US', 'IN', 'GB', 'CA', 'AU', 'DE', 'JP'];
  const SESSION_ID_REGEX = /^[a-z0-9][a-z0-9_-]{2,31}$/;
  const EMAIL_REGEX = /^[^\s@]+@([^\s@.]+\.)+[^\s@.]{2,}$/;
  const ROOM_CODE_REGEX = /^[A-Z0-9]{6}$/;
  const ID_PREFIXES = ['reel', 'noir', 'frame', 'lens', 'kino', 'spool', 'print', 'matte'];

  const OFFLINE_PREVIEW_SLICES = [
    { id: '001', title: 'Beyond the Infinite Two Minutes', year: '2020', language: 'Japanese', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A Kyoto cafe owner discovers his downstairs monitor displays events two minutes into the future, triggering an ingenious single-take time loop.' },
    { id: '022', title: 'Cure', year: '1997', language: 'Japanese', tier: 'underrated', type: 'movie', subcategory: 'Mystery', synopsis: 'A Tokyo detective investigates eerie murders linked to a quiet drifter with hypnotic power.' },
    { id: '002', title: 'River', year: '2023', language: 'Japanese', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A Kyoto inn becomes trapped in a repeating two-minute cycle.' },
    { id: '004', title: 'Aniara', year: '2018', language: 'Swedish', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A luxury Mars transport is knocked off course into deep space.' },
    { id: '005', title: 'The Vast of Night', year: '2019', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A switchboard operator and DJ chase a strange 1950s radio signal.' },
    { id: '019', title: 'Brick', year: '2005', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Neo-Noir', synopsis: 'Hardboiled detective noir set in a California high school.' },
    { id: '099', title: 'Primer', year: '2004', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'Two garage engineers build a bafflingly dense time-travel device.' },
    { id: '020', title: 'Blue Ruin', year: '2013', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Thriller', synopsis: 'A soft-spoken drifter sets out on an improvised revenge journey.' },
    { id: '098', title: 'Triangle', year: '2009', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Mystery', synopsis: 'Yacht passengers board an abandoned ocean liner caught in a loop.' },
    { id: '009', title: 'Coherence', year: '2013', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A passing comet fractures reality during an intimate dinner party.' },
    { id: '003', title: 'Timecrimes', year: '2007', language: 'Spanish', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A suburban man stumbles into a looping time-travel thriller.' },
    { id: '006', title: 'Prospect', year: '2018', language: 'English', tier: 'underrated', type: 'movie', subcategory: 'Sci-Fi', synopsis: 'A father and daughter mine toxic alien moons.' },
  ];

  const OFFLINE_WATCHED_EXTRAS = [
    { id: '015', title: 'eXistenZ', year: '1999', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: "David Cronenberg's surreal, organic VR-game thriller blurring reality and fleshy game pods." },
    { id: '016', title: 'World on a Wire', year: '1973', language: 'German (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: "Fassbinder's sleek two-part simulated-reality paranoid thriller decades ahead of its time." },
  ];

  const OFFLINE_EXTRA_POOL = [
    { id: '007', title: 'Upstream Color', year: '2013', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Experimental, sensory sci-fi romance built around mind-controlling organisms and fractured lives.' },
    { id: '008', title: 'The Endless', year: '2017', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Lo-fi cosmic mystery about two brothers revisiting the UFO death cult they escaped years earlier.' },
    { id: '010', title: 'The Infinite Man', year: '2014', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Sharp Australian three-person time-loop romantic comedy set at an empty outback motel.' },
    { id: '011', title: 'Save the Green Planet!', year: '2003', language: 'Korean (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Wild genre-bending dark comedy and thriller about a man convinced his cruel boss is an alien.' },
    { id: '012', title: 'Strange Days', year: '1995', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Visionary cyberpunk neo-noir unfolding across the chaotic final hours of 1999 in Los Angeles.' },
    { id: '013', title: 'Dark City', year: '1998', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Expressionist sci-fi noir about an amnesiac hunted through a nocturnal city reshaped every midnight.' },
    { id: '014', title: 'The Thirteenth Floor', year: '1999', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Overlooked simulation-noir thriller exploring nested virtual worlds of 1937 and 1999 Los Angeles.' },
    { id: '017', title: 'The Quiet Earth', year: '1985', language: 'English', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Haunting New Zealand post-apocalyptic mystery about a scientist waking up seemingly alone on Earth.' },
    { id: '018', title: 'Summer Time Machine Blues', year: '2005', language: 'Japanese (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '1. Sci-Fi, Speculative & Mind-Bending Movies', synopsis: 'Joyful college sci-fi club comedy where students use a time machine just to save a broken AC remote.' },
    { id: '021', title: 'Under the Silver Lake', year: '2018', language: 'English', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Paranoid puzzle-box neo-noir following an aimless slacker decoding secret pop-culture clues in LA.' },
    { id: '023', title: 'Confessions', year: '2010', language: 'Japanese (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Ice-cold, razor-edged revenge thriller narrated by a middle-school teacher addressing her class.' },
    { id: '024', title: 'No Mercy', year: '2010', language: 'Korean (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Twisty forensic-pathologist thriller racing to save a kidnapped daughter through a lethal mind game.' },
    { id: '025', title: 'Memoir of a Murderer', year: '2017', language: 'Korean (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: "Retired serial killer losing his memory to Alzheimer's fights to protect his daughter from a new killer." },
    { id: '026', title: 'The Invisible Guest', year: '2016', language: 'Spanish (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Clockwork locked-room Spanish mystery peeling back unreliable testimony layer by layer.' },
    { id: '027', title: 'Tell No One', year: '2006', language: 'French (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Breathless French thriller about a doctor receiving evidence suggesting his murdered wife is alive.' },
    { id: '028', title: 'The Vanishing', year: '1988', language: 'Dutch / French (English Subtitles)', tier: 'underrated', type: 'movie', subcategory: '2. Mystery, Neo-Noir & Psychological Thrillers', synopsis: 'Chilling, clinically unnerving psychological masterpiece about obsession after a sudden disappearance.' },
  ];

  const TYPE_LABELS = {
    movie: 'Movie',
    tv: 'TV Show',
    anime_series: 'Anime Series',
    anime_movie: 'Anime Movie',
    other: 'Docs & More',
  };

  const els = {
    filterPools: document.getElementById('filter-pools'),
    poolAllBtn: document.getElementById('pool-all-btn'),
    filterTiers: document.getElementById('filter-tiers'),
    filterDecade: document.getElementById('filter-decade'),
    filterLanguage: document.getElementById('filter-language'),
    filterSearch: document.getElementById('filter-search'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    themeToggleBtn: document.getElementById('theme-toggle-btn'),
    eligibleCount: document.getElementById('eligible-count'),
    sessionBtn: document.getElementById('session-btn'),
    wheelStage: document.querySelector('.wheel-stage'),
    wheelShell: document.getElementById('wheel-shell'),
    wheelPointer: document.getElementById('wheel-pointer'),
    needleReadout: document.getElementById('needle-readout'),
    needleText: document.getElementById('needle-text'),
    spinBtn: document.getElementById('spin-btn'),
    spinBtnLabel: document.getElementById('spin-btn-label'),
    reshuffleBtn: document.getElementById('reshuffle-btn'),
    muteBtn: document.getElementById('mute-btn'),
    tabQueue: document.getElementById('tab-queue'),
    tabArchive: document.getElementById('tab-archive'),
    tabBrowse: document.getElementById('tab-browse'),
    ledgerTabIndicator: document.getElementById('ledger-tab-indicator'),
    toastBanner: document.getElementById('toast-banner'),
    panelQueue: document.getElementById('panel-queue'),
    panelArchive: document.getElementById('panel-archive'),
    panelBrowse: document.getElementById('panel-browse'),
    archiveToolbar: document.getElementById('archive-toolbar'),
    archiveRatingSummary: document.getElementById('archive-rating-summary'),
    archiveSortRecent: document.getElementById('archive-sort-recent'),
    archiveSortTop: document.getElementById('archive-sort-top'),
    queueCount: document.getElementById('queue-count'),
    archiveCount: document.getElementById('archive-count'),
    browseCount: document.getElementById('browse-count'),
    queueList: document.getElementById('queue-list'),
    archiveList: document.getElementById('archive-list'),
    browseList: document.getElementById('browse-list'),
    noteTitle: document.getElementById('note-title'),
    noteMeta: document.getElementById('note-meta'),
    noteMediaRow: document.getElementById('note-media-row'),
    noteRuntimeBadge: document.getElementById('note-runtime-badge'),
    noteTrailerLink: document.getElementById('note-trailer-link'),
    notePosterImg: document.getElementById('note-poster-img'),
    noteSynopsis: document.getElementById('note-synopsis'),
    programWatchBtn: document.getElementById('program-watch-btn'),
    filterSubcategory: document.getElementById('filter-subcategory'),
    subcategoryPicker: document.getElementById('subcategory-picker'),
    subcategoryTriggerBtn: document.getElementById('subcategory-trigger-btn'),
    subcategoryTriggerLabel: document.getElementById('subcategory-trigger-label'),
    subcategoryPopover: document.getElementById('subcategory-popover'),
    subcategoryFilterInput: document.getElementById('subcategory-filter-input'),
    subcategoryOptionsList: document.getElementById('subcategory-options-list'),
    modeSampleBtn: document.getElementById('mode-sample-btn'),
    modeFullBtn: document.getElementById('mode-full-btn'),
    modeKnockoutBtn: document.getElementById('mode-knockout-btn'),
    moodBuilderBtn: document.getElementById('mood-builder-btn'),
    moodBanner: document.getElementById('mood-banner'),
    moodBannerText: document.getElementById('mood-banner-text'),
    moodExitBtn: document.getElementById('mood-exit-btn'),
    knockoutHud: document.getElementById('knockout-hud'),
    knockoutStatusText: document.getElementById('knockout-status-text'),
    knockoutResetBtn: document.getElementById('knockout-reset-btn'),
    knockoutPills: document.getElementById('knockout-pills'),
    resetFiltersBtn: document.getElementById('reset-filters-btn'),
    poolSummaryReadout: document.getElementById('pool-summary-readout'),
    dossierSessionName: document.getElementById('dossier-session-name'),
    dossierWatchingCount: document.getElementById('dossier-watching-count'),
    dossierWatchedCount: document.getElementById('dossier-watched-count'),
    dossierAvgRating: document.getElementById('dossier-avg-rating'),
    dossierEligibleCount: document.getElementById('dossier-eligible-count'),
    openSessionDrawerBtn: document.getElementById('open-session-drawer-btn'),
    restoreAllWatchedBtn: document.getElementById('restore-all-watched-btn'),
    mediumIndexGrid: document.getElementById('medium-index-grid'),
    sessionModal: document.getElementById('session-modal'),
    sessionModalTitle: document.getElementById('session-modal-title'),
    sessionCloseBtn: document.getElementById('session-close-btn'),
    sessionAuthView: document.getElementById('session-auth-view'),
    sessionAuthLead: document.getElementById('session-auth-lead'),
    authMethodTabs: document.getElementById('auth-method-tabs'),
    authMethodEmail: document.getElementById('auth-method-email'),
    authMethodSession: document.getElementById('auth-method-session'),
    authOauthPanel: document.getElementById('auth-oauth-panel'),
    authGoogleBtn: document.getElementById('auth-google-btn'),
    authTabLogin: document.getElementById('auth-tab-login'),
    authTabRegister: document.getElementById('auth-tab-register'),
    authConfirmBanner: document.getElementById('auth-confirm-banner'),
    authConfirmTitle: document.getElementById('auth-confirm-title'),
    authConfirmBody: document.getElementById('auth-confirm-body'),
    sessionAuthForm: document.getElementById('session-auth-form'),
    authEmailField: document.getElementById('auth-email-field'),
    authEmail: document.getElementById('auth-email'),
    authEmailHint: document.getElementById('auth-email-hint'),
    authSessionIdField: document.getElementById('auth-session-id-field'),
    authSessionId: document.getElementById('auth-session-id'),
    generateSessionIdBtn: document.getElementById('generate-session-id-btn'),
    authPassword: document.getElementById('auth-password'),
    togglePasswordBtn: document.getElementById('toggle-password-btn'),
    authConfirmRow: document.getElementById('auth-confirm-row'),
    authPasswordConfirm: document.getElementById('auth-password-confirm'),
    authSubmitBtn: document.getElementById('auth-submit-btn'),
    authBackToActiveBtn: document.getElementById('auth-back-to-active-btn'),
    sessionActiveView: document.getElementById('session-active-view'),
    activeSessionKicker: document.getElementById('active-session-kicker'),
    activeSessionIdLabel: document.getElementById('active-session-id-label'),
    activeSessionWatchingCount: document.getElementById('active-session-watching-count'),
    activeSessionWatchedCount: document.getElementById('active-session-watched-count'),
    activeSessionAvgRating: document.getElementById('active-session-avg-rating'),
    sessionWatchRegion: document.getElementById('session-watch-region'),
    sessionUpdateEmailForm: document.getElementById('session-email-update-form'),
    sessionUpdateEmailInput: document.getElementById('session-update-email'),
    sessionUpdateEmailBtn: document.getElementById('session-update-email-btn'),
    sessionUpdateEmailHint: document.getElementById('session-update-email-hint'),
    sessionLogoutBtn: document.getElementById('session-logout-btn'),
    sessionSwitchBtn: document.getElementById('session-switch-btn'),
    sessionFeedback: document.getElementById('session-feedback'),
    winnerModal: document.getElementById('winner-modal'),
    winnerCloseBtn: document.getElementById('winner-close-btn'),
    winnerKicker: document.getElementById('winner-kicker'),
    winnerModalTitle: document.getElementById('winner-modal-title'),
    winnerMediaCard: document.getElementById('winner-media-card'),
    winnerPosterImg: document.getElementById('winner-poster-img'),
    winnerRuntimePill: document.getElementById('winner-runtime-pill'),
    winnerTrailerLink: document.getElementById('winner-trailer-link'),
    winnerBadges: document.getElementById('winner-badges'),
    winnerSynopsis: document.getElementById('winner-synopsis'),
    winnerCountdownBox: document.getElementById('winner-countdown-box'),
    winnerCountdownLabel: document.getElementById('winner-countdown-label'),
    winnerTimerReadout: document.getElementById('winner-timer-readout'),
    winnerTrack: document.getElementById('winner-track'),
    winnerProgressFill: document.getElementById('winner-progress-fill'),
    winnerRatingBox: document.getElementById('winner-rating-box'),
    winnerRatingStars: document.getElementById('winner-rating-stars'),
    winnerRatingNote: document.getElementById('winner-rating-note'),
    winnerKeepBtn: document.getElementById('winner-keep-btn'),
    winnerSigninBtn: document.getElementById('winner-signin-btn'),
    winnerWatchedBtn: document.getElementById('winner-watched-btn'),
    winnerRestoreBtn: document.getElementById('winner-restore-btn'),
    roomNavBtn: document.getElementById('room-nav-btn'),
    roomNavDot: document.getElementById('room-nav-dot'),
    roomNavLabel: document.getElementById('room-nav-label'),
    roomNavBadge: document.getElementById('room-nav-badge'),
    liveRoomBar: document.getElementById('live-room-bar'),
    roomRoleBadge: document.getElementById('room-role-badge'),
    roomCodeBadge: document.getElementById('room-code-badge'),
    roomConnBadge: document.getElementById('room-conn-badge'),
    roomViewersPill: document.getElementById('room-viewers-pill'),
    roomPresenceChips: document.getElementById('room-presence-chips'),
    roomCopyLinkBtn: document.getElementById('room-copy-link-btn'),
    roomManageBtn: document.getElementById('room-manage-btn'),
    roomLeaveBtn: document.getElementById('room-leave-btn'),
    roomModal: document.getElementById('room-modal'),
    roomCloseBtn: document.getElementById('room-close-btn'),
    roomLobbyView: document.getElementById('room-lobby-view'),
    roomTabCreate: document.getElementById('room-tab-create'),
    roomTabJoin: document.getElementById('room-tab-join'),
    roomCreatePanel: document.getElementById('room-create-panel'),
    roomCreateForm: document.getElementById('room-create-form'),
    roomHostNameInput: document.getElementById('room-host-name-input'),
    roomCreateSubmitBtn: document.getElementById('room-create-submit-btn'),
    roomJoinPanel: document.getElementById('room-join-panel'),
    roomJoinForm: document.getElementById('room-join-form'),
    roomJoinCodeInput: document.getElementById('room-join-code-input'),
    roomGuestNameInput: document.getElementById('room-guest-name-input'),
    roomJoinSubmitBtn: document.getElementById('room-join-submit-btn'),
    roomActiveView: document.getElementById('room-active-view'),
    roomActiveRoleKicker: document.getElementById('room-active-role-kicker'),
    roomActiveCodeLabel: document.getElementById('room-active-code-label'),
    roomInviteUrlLabel: document.getElementById('room-invite-url-label'),
    roomModalCopyBtn: document.getElementById('room-modal-copy-btn'),
    roomActiveViewersCount: document.getElementById('room-active-viewers-count'),
    roomModalMembersList: document.getElementById('room-modal-members-list'),
    roomModalLeaveBtn: document.getElementById('room-modal-leave-btn'),
    roomFeedback: document.getElementById('room-feedback'),
    winnerWatchPanel: document.getElementById('winner-watch-panel'),
    winnerWatchRegion: document.getElementById('winner-watch-region'),
    winnerWatchContent: document.getElementById('winner-watch-content'),
    watchModal: document.getElementById('watch-modal'),
    watchModalKicker: document.getElementById('watch-modal-kicker'),
    watchModalTitle: document.getElementById('watch-modal-title'),
    closeWatchModalBtn: document.getElementById('close-watch-modal-btn'),
    watchModalMeta: document.getElementById('watch-modal-meta'),
    watchModalMediaRow: document.getElementById('watch-modal-media-row'),
    watchModalPosterImg: document.getElementById('watch-modal-poster-img'),
    watchModalRuntimePill: document.getElementById('watch-modal-runtime-pill'),
    watchModalTrailerLink: document.getElementById('watch-modal-trailer-link'),
    watchModalRegion: document.getElementById('watch-modal-region'),
    watchModalBody: document.getElementById('watch-modal-body'),
    moodModal: document.getElementById('mood-modal'),
    moodModalCloseBtn: document.getElementById('mood-modal-close-btn'),
    moodPresets: document.getElementById('mood-presets'),
    moodForm: document.getElementById('mood-form'),
    moodPromptInput: document.getElementById('mood-prompt-input'),
    moodCountSelect: document.getElementById('mood-count-select'),
    moodBuildBtn: document.getElementById('mood-build-btn'),
    moodFeedback: document.getElementById('mood-feedback'),
    wheelStageEyebrow: document.querySelector('.wheel-stage .stage-eyebrow'),
    recommendedModeBtn: document.getElementById('recommended-mode-btn'),
    recommendedModeCount: document.getElementById('recommended-mode-count'),
    addMovieBtn: document.getElementById('add-movie-btn'),
    addMoviePendingBadge: document.getElementById('add-movie-pending-badge'),
    recommendModal: document.getElementById('recommend-modal'),
    recommendCloseBtn: document.getElementById('recommend-close-btn'),
    recInviteBanner: document.getElementById('rec-invite-banner'),
    recLookupForm: document.getElementById('rec-lookup-form'),
    recTitleInput: document.getElementById('rec-title-input'),
    recFriendInput: document.getElementById('rec-friend-input'),
    recTypeSelect: document.getElementById('rec-type-select'),
    recYearHintInput: document.getElementById('rec-year-hint-input'),
    recAutofillBtn: document.getElementById('rec-autofill-btn'),
    recManualBtn: document.getElementById('rec-manual-btn'),
    recLookupStatus: document.getElementById('rec-lookup-status'),
    recReviewPanel: document.getElementById('rec-review-panel'),
    recAutofillSourcePill: document.getElementById('rec-autofill-source-pill'),
    recEditTitle: document.getElementById('rec-edit-title'),
    recEditYear: document.getElementById('rec-edit-year'),
    recEditLanguage: document.getElementById('rec-edit-language'),
    recEditType: document.getElementById('rec-edit-type'),
    recEditTier: document.getElementById('rec-edit-tier'),
    recEditSubcategory: document.getElementById('rec-edit-subcategory'),
    recSubcategoryDatalist: document.getElementById('rec-subcategory-datalist'),
    recEditFriend: document.getElementById('rec-edit-friend'),
    recEditSynopsis: document.getElementById('rec-edit-synopsis'),
    recDuplicateRow: document.getElementById('rec-duplicate-row'),
    recDuplicateBanner: document.getElementById('rec-duplicate-banner'),
    recVoteDupBtn: document.getElementById('rec-vote-dup-btn'),
    recAcceptBtn: document.getElementById('rec-accept-btn'),
    recClearBtn: document.getElementById('rec-clear-btn'),
    recSubmitFeedback: document.getElementById('rec-submit-feedback'),
    recBatchProgressLabel: document.getElementById('rec-batch-progress-label'),
    recBatchTimer: document.getElementById('rec-batch-timer'),
    recBatchProgressFill: document.getElementById('rec-batch-progress-fill'),
    recCopyInviteBtn: document.getElementById('rec-copy-invite-btn'),
    recSyncNowBtn: document.getElementById('rec-sync-now-btn'),
    recAdminBar: document.getElementById('rec-admin-bar'),
    recAdminPinInput: document.getElementById('rec-admin-pin-input'),
    recAdminUnlockBtn: document.getElementById('rec-admin-unlock-btn'),
    recBatchFeedback: document.getElementById('rec-batch-feedback'),
    recPendingCount: document.getElementById('rec-pending-count'),
    recPendingList: document.getElementById('rec-pending-list'),
    recActiveCount: document.getElementById('rec-active-count'),
    recActiveList: document.getElementById('rec-active-list'),
  };

  const sound = createSoundEngine();
  const motion = createMotionController();
  let lastTickSoundAt = 0;

  let catalog = { items: [], recommendedItems: [], parts: [], subcategories: [] };
  let normalCatalogItems = [];
  let recommendedCatalogItems = [];
  let recommendationsState = {
    pending: [],
    active: [],
    suppressedCatalogIds: [],
    retired: [],
    quota: 5,
    batchWindowStartedAt: null,
    lastSyncedAt: null,
    geminiConfigured: false,
    adminPinRequired: false,
  };
  let wheelScope = 'all';
  let suggestOnlyMode = false;
  let adminPinToken = '';
  let recAutofillSource = 'manual';
  let autofillInFlight = false;
  let recMutationInFlight = false;
  let recSyncPollInFlight = false;
  let lastRecSyncPollAt = 0;
  let dupCheckTimer = null;
  let dupCheckSeq = 0;
  let lastDupKind = 'none';
  let lastDupTarget = null;
  let catalogById = new Map();
  let publicConfig = {
    supabaseConfigured: false,
    supabaseUrl: '',
    realtimeWsUrl: '',
    supabasePublishableKey: '',
  };
  let sessionState = { authenticated: false, authMode: 'guest', supabaseUser: null, session: null };
  let offlinePreviewSession = null;
  let prefs = { muted: sound.isMuted(), watchRegion: 'US', theme: 'light' };
  let toastTimer = null;
  let serverTimeOffsetMs = 0;
  let guestExcludedIds = new Set();
  let pendingSaveId = null;
  let currentWinnerId = null;
  let currentWatchModalItem = null;
  let activeNoteItem = OFFLINE_PREVIEW_SLICES[0];
  let authMethod = 'session';
  let authMode = 'login';
  let pendingEmailConfirmation = null;
  let pendingEmailChange = null;
  let showAuthViewWhileSignedIn = false;
  let authInFlight = false;
  let activeRoom = null;
  let roomRealtimeClient = null;
  let roomStatus = 'idle';
  let roomPresence = { count: 0, members: [] };
  let roomModalTab = 'create';
  let roomInFlight = false;
  let roomPollTimer = null;
  let roomFilterSyncTimer = null;
  let roomUserKey = '';
  let roomDisplayName = '';
  let roomLastSettledSpinId = null;
  let roomActiveAnimatingSpinId = null;
  let roomLastKnockoutKey = null;
  let roomActiveAnimatingKnockoutKey = null;
  let roomSessionEpoch = 0;
  let hostSpinPending = false;
  let hostKnockoutPending = false;
  let roomReconcilePromise = null;
  let roomReconcileQueued = false;
  let pendingBroadcastAnimate = false;
  let roomBroadcastDeferredTimer = null;
  const roomBroadcastTimestamps = [];
  const roomCancelledSpinIds = new Set();
  let mutationInFlight = false;
  let expirySyncInFlight = false;
  let lastExpirySyncAt = 0;
  let winnerDraftRating = null;
  let archiveSortMode = 'recent';
  const savingRatingIds = new Set();
  const openNoteEditorIds = new Set();
  const noteDraftById = new Map();
  const ratingErrorById = new Map();

  const MAX_WATCH_CACHE_ENTRIES = 200;
  const WATCH_PROVIDER_GROUPS = [
    { key: 'flatrate', label: 'STREAM', included: true },
    { key: 'free', label: 'FREE', included: true },
    { key: 'ads', label: 'ADS', included: false },
    { key: 'rent', label: 'RENT', included: false },
    { key: 'buy', label: 'BUY', included: false },
  ];
  const watchCache = new Map();
  const watchInflight = new Map();
  const panelRequestSeq = { winner: 0, modal: 0 };
  const activeWatchPanelItem = { winner: null, modal: null };
  const mediaByItemId = new Map();

  let knockoutState = {
    order: [],
    pool: [],
    eliminated: [],
    champion: null,
  };
  let moodState = null;
  let preMoodWheelMode = 'sample';
  let moodInFlight = false;

  let activeFilters = {
    types: [...ALL_TYPES],
    tiers: [...ALL_TIERS],
    subcategory: 'all',
    decade: 'all',
    language: 'all',
    search: '',
  };
  let wheelMode = 'sample';
  let wheelSlices = [...OFFLINE_PREVIEW_SLICES];
  let spinInFlight = false;
  let pendingFilterRedraw = false;
  let onlineMode = false;
  let apiAvailable = false;

  function purgeLegacySessionsStorage() {
    try {
      global.localStorage.removeItem(LEGACY_SESSIONS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }

  function normalizeWatchRegion(code) {
    if (typeof code !== 'string') return 'US';
    const upper = code.trim().toUpperCase();
    return SUPPORTED_WATCH_REGIONS.includes(upper) ? upper : 'US';
  }

  function normalizeTheme(theme) {
    return theme === 'dark' ? 'dark' : 'light';
  }

  function loadPrefs() {
    const defaults = { muted: sound.isMuted(), watchRegion: 'US', theme: 'light' };
    try {
      const raw = global.localStorage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaults;
      const watchRegion = normalizeWatchRegion(parsed.watchRegion);
      const muted = typeof parsed.muted === 'boolean' ? parsed.muted : defaults.muted;
      const theme = normalizeTheme(parsed.theme);
      return { muted, watchRegion, theme };
    } catch {
      return defaults;
    }
  }

  function savePrefs() {
    try {
      global.localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({
          muted: Boolean(prefs.muted),
          watchRegion: prefs.watchRegion,
          theme: normalizeTheme(prefs.theme),
        }),
      );
    } catch {
      // Ignore storage errors
    }
  }

  function applyTheme(nextTheme, { persist = false, refreshCanvas = true } = {}) {
    const resolved = normalizeTheme(nextTheme);
    prefs.theme = resolved;
    document.documentElement.dataset.theme = resolved;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', resolved === 'dark' ? '#000000' : '#f5f5f7');
    }
    if (els.themeToggleBtn) {
      const isDark = resolved === 'dark';
      els.themeToggleBtn.setAttribute('aria-pressed', String(isDark));
      els.themeToggleBtn.setAttribute(
        'aria-label',
        isDark ? 'Switch to Light Appearance' : 'Switch to Dark Appearance',
      );
    }
    if (persist) savePrefs();
    if (refreshCanvas && typeof wheel?.refreshTheme === 'function') {
      wheel.refreshTheme();
    }
  }

  function syncSearchClearButton() {
    if (!els.searchClearBtn || !els.filterSearch) return;
    els.searchClearBtn.hidden = els.filterSearch.value.length === 0;
  }

  function showToast(message) {
    if (!els.toastBanner || !message) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    els.toastBanner.textContent = message;
    els.toastBanner.hidden = false;
    if (global.gsap) {
      global.gsap.fromTo(
        els.toastBanner,
        { opacity: 0, y: 12, scale: 0.96 },
        { opacity: 1, y: 0, scale: 1, duration: 0.24, ease: 'power3.out', clearProps: 'transform' },
      );
    }
    toastTimer = setTimeout(() => {
      if (global.gsap) {
        global.gsap.to(els.toastBanner, {
          opacity: 0,
          y: 8,
          duration: 0.18,
          ease: 'power2.in',
          onComplete: () => {
            if (els.toastBanner) {
              els.toastBanner.hidden = true;
              global.gsap.set(els.toastBanner, { clearProps: 'opacity,transform' });
            }
          },
        });
      } else {
        els.toastBanner.hidden = true;
      }
      toastTimer = null;
    }, 3400);
  }

  function getWatchRegion() {
    return prefs.watchRegion;
  }

  function syncRegionSelects(region) {
    const selects = [els.sessionWatchRegion, els.winnerWatchRegion, els.watchModalRegion];
    for (const sel of selects) {
      if (sel) sel.value = region;
    }
  }

  function setWatchRegion(code) {
    prefs.watchRegion = normalizeWatchRegion(code);
    savePrefs();
    syncRegionSelects(prefs.watchRegion);
    return prefs.watchRegion;
  }

  async function persistSupabaseWatchRegion(regionCode) {
    const resolved = setWatchRegion(regionCode);
    if (!apiAvailable || !sessionState.authenticated || sessionState.authMode !== 'supabase') {
      return resolved;
    }
    try {
      const data = await apiJson('/api/region', {
        method: 'POST',
        body: JSON.stringify({ region: resolved }),
      });
      if (data?.session) {
        sessionState.session = data.session;
      }
      if (data?.region) {
        setWatchRegion(data.region);
      }
    } catch {
      // Region preference still saved locally in cr prefs if network call fails
    }
    return getWatchRegion();
  }

  function extractStartYear(yearStr) {
    if (typeof yearStr !== 'string' && typeof yearStr !== 'number') return '';
    const match = String(yearStr).match(/(?:^|\D)(\d{4})(?!\d)/);
    return match ? match[1] : '';
  }

  function isSafeHttpsUrl(url) {
    if (typeof url !== 'string' || !url.startsWith('https://')) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function isSafeWatchProviderUrl(url) {
    if (!isSafeHttpsUrl(url)) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return (
        host === 'justwatch.com' ||
        host.endsWith('.justwatch.com') ||
        host === 'themoviedb.org' ||
        host.endsWith('.themoviedb.org')
      );
    } catch {
      return false;
    }
  }

  function reportActionError(message) {
    if (els.sessionModal?.open && els.sessionFeedback) {
      els.sessionFeedback.textContent = message;
      return;
    }
    showToast(message);
  }

  function buildClientWatchLinks(item, region = getWatchRegion()) {
    const resolvedRegion = normalizeWatchRegion(region);
    const title = String(item?.title ?? '').trim();
    const startYear = extractStartYear(item?.year);
    const queryWithYear = startYear ? `${title} ${startYear}` : title;
    const encodedTitle = encodeURIComponent(title);

    const links = [
      {
        label: 'JustWatch',
        kind: 'aggregator',
        url: `https://www.justwatch.com/${resolvedRegion.toLowerCase()}/search?q=${encodedTitle}`,
      },
      {
        label: 'IMDb',
        kind: 'catalog',
        url: `https://www.imdb.com/find/?q=${encodeURIComponent(queryWithYear)}&s=tt`,
      },
    ];

    const type = item?.type;
    if (type === 'anime_series' || type === 'anime_movie') {
      links.push(
        {
          label: 'Crunchyroll',
          kind: 'streaming',
          url: `https://www.crunchyroll.com/search?q=${encodedTitle}`,
        },
        {
          label: 'AniList',
          kind: 'catalog',
          url: `https://anilist.co/search/anime?search=${encodedTitle}`,
        },
      );
    } else if (type === 'movie') {
      links.push(
        {
          label: 'TMDB',
          kind: 'catalog',
          url: `https://www.themoviedb.org/search/movie?query=${encodedTitle}`,
        },
        {
          label: 'Letterboxd',
          kind: 'catalog',
          url: `https://letterboxd.com/search/${encodedTitle}/`,
        },
      );
    } else {
      const tmdbPath = type === 'tv' ? '/tv' : '';
      const watchQuery = `where to watch ${queryWithYear}`;
      links.push(
        {
          label: 'TMDB',
          kind: 'catalog',
          url: `https://www.themoviedb.org/search${tmdbPath}?query=${encodedTitle}`,
        },
        {
          label: 'Watch Search',
          kind: 'search',
          url: `https://www.google.com/search?q=${encodeURIComponent(watchQuery)}`,
        },
      );
    }

    return links;
  }

  function getCachedWatchData(key) {
    const entry = watchCache.get(key);
    if (!entry) return null;
    watchCache.delete(key);
    watchCache.set(key, entry);
    return entry;
  }

  function setCachedWatchData(key, payload) {
    if (watchCache.has(key)) {
      watchCache.delete(key);
    }
    while (watchCache.size >= MAX_WATCH_CACHE_ENTRIES) {
      const oldestKey = watchCache.keys().next().value;
      watchCache.delete(oldestKey);
    }
    watchCache.set(key, payload);
  }

  function buildFallbackWatchPayload(item, region) {
    const resolvedRegion = normalizeWatchRegion(region);
    return {
      id: item.id,
      region: resolvedRegion,
      mode: 'links_only',
      tmdb: null,
      links: buildClientWatchLinks(item, resolvedRegion),
      fallback: true,
    };
  }

  async function fetchWhereToWatch(item, region) {
    const resolvedRegion = normalizeWatchRegion(region);
    if (!apiAvailable) {
      return buildFallbackWatchPayload(item, resolvedRegion);
    }

    const cacheKey = `${item.id}:${resolvedRegion}`;
    const cached = getCachedWatchData(cacheKey);
    if (cached) return cached;

    if (watchInflight.has(cacheKey)) {
      return watchInflight.get(cacheKey);
    }

    const requestPromise = (async () => {
      try {
        const data = await apiJson(
          `/api/where-to-watch?id=${encodeURIComponent(item.id)}&region=${encodeURIComponent(resolvedRegion)}`,
          { method: 'GET' },
        );
        const payload = {
          id: data?.id || item.id,
          region: normalizeWatchRegion(data?.region || resolvedRegion),
          mode: data?.mode === 'tmdb_plus_links' ? 'tmdb_plus_links' : 'links_only',
          tmdb: data?.tmdb || null,
          media: data?.media || null,
          links: Array.isArray(data?.links) && data.links.length > 0
            ? data.links
            : buildClientWatchLinks(item, resolvedRegion),
          fallback: false,
        };
        if (payload.media) {
          mediaByItemId.set(item.id, payload.media);
        }
        setCachedWatchData(cacheKey, payload);
        return payload;
      } catch {
        return buildFallbackWatchPayload(item, resolvedRegion);
      } finally {
        watchInflight.delete(cacheKey);
      }
    })();

    watchInflight.set(cacheKey, requestPromise);
    return requestPromise;
  }

  function createExternalArrowSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'watch-link-arrow');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M4.5 11.5L11.5 4.5M6 4.5H11.5V10');
    svg.append(path);
    return svg;
  }

  function renderWatchPanel(containerEl, payload) {
    if (!containerEl || !payload) return;
    containerEl.innerHTML = '';

    if (payload.mode === 'tmdb_plus_links' && payload.tmdb) {
      const groupsEl = document.createElement('div');
      groupsEl.className = 'watch-provider-groups';
      let hasProviders = false;

      for (const group of WATCH_PROVIDER_GROUPS) {
        const providers = Array.isArray(payload.tmdb[group.key]) ? payload.tmdb[group.key] : [];
        const validProviders = providers.filter((p) => p && typeof p.name === 'string' && p.name.trim() !== '');
        if (validProviders.length === 0) continue;

        hasProviders = true;
        const row = document.createElement('div');
        row.className = 'watch-group-row';

        const label = document.createElement('span');
        label.className = 'watch-group-label';
        label.textContent = group.label;

        const list = document.createElement('div');
        list.className = 'watch-provider-list';
        for (const provider of validProviders) {
          const pill = document.createElement('span');
          pill.className = `watch-provider-pill ${group.included ? 'is-included' : 'is-transactional'}`;
          pill.textContent = provider.name.trim();
          list.append(pill);
        }

        row.append(label, list);
        groupsEl.append(row);
      }

      if (hasProviders) {
        containerEl.append(groupsEl);
      } else {
        const note = document.createElement('p');
        note.className = 'watch-status-note';
        note.textContent = `No streaming or rental providers listed in ${payload.region}. Try the search links below.`;
        containerEl.append(note);
      }

      const attribution = document.createElement('p');
      attribution.className = 'watch-attribution';
      attribution.append(document.createTextNode('Data via TMDB & JustWatch'));
      if (isSafeWatchProviderUrl(payload.tmdb.justWatchUrl)) {
        attribution.append(document.createTextNode(' · '));
        const jwLink = document.createElement('a');
        jwLink.className = 'watch-attribution-link';
        jwLink.href = payload.tmdb.justWatchUrl;
        jwLink.target = '_blank';
        jwLink.rel = 'noopener noreferrer';
        jwLink.append(document.createTextNode('JustWatch listing'), createExternalArrowSvg());
        attribution.append(jwLink);
      }
      containerEl.append(attribution);
    } else {
      const note = document.createElement('p');
      note.className = 'watch-status-note';
      note.textContent = 'Curated platform search links';
      containerEl.append(note);
    }

    const linkGrid = document.createElement('div');
    linkGrid.className = 'watch-link-grid';
    for (const link of payload.links || []) {
      if (!link || !isSafeHttpsUrl(link.url)) continue;
      const anchor = document.createElement('a');
      anchor.className = 'watch-link-btn';
      anchor.href = link.url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = String(link.label || 'Watch');
      anchor.append(labelSpan, createExternalArrowSvg());
      linkGrid.append(anchor);
    }
    containerEl.append(linkGrid);
    motion.animateWatchPanel(containerEl);
  }

  function isSafeTmdbPosterUrl(rawUrl) {
    if (!isSafeHttpsUrl(rawUrl)) return false;
    try {
      const parsed = new URL(rawUrl);
      return parsed.hostname.toLowerCase() === 'image.tmdb.org' && parsed.pathname.startsWith('/t/p/');
    } catch {
      return false;
    }
  }

  function isSafeTrailerUrl(rawUrl) {
    if (!isSafeHttpsUrl(rawUrl)) return false;
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.hostname.toLowerCase();
      return host === 'www.youtube.com' || host === 'youtube.com' || host === 'youtu.be';
    } catch {
      return false;
    }
  }

  function applyMediaElements({ containerEl, posterEl, runtimeEl, trailerEl }, media, title = '') {
    if (!containerEl) return;
    const posterUrl = media && isSafeTmdbPosterUrl(media.posterUrl) ? media.posterUrl : null;
    const runtimeMinutes =
      media && Number.isInteger(media.runtimeMinutes) && media.runtimeMinutes > 0
        ? media.runtimeMinutes
        : null;
    const trailerUrl = media && isSafeTrailerUrl(media.trailerUrl) ? media.trailerUrl : null;

    if (posterEl) {
      if (posterUrl) {
        posterEl.alt = title ? `${title} poster` : 'Title poster';
        posterEl.src = posterUrl;
        posterEl.hidden = false;
        if (!posterEl._errorBound) {
          posterEl._errorBound = true;
          posterEl.addEventListener('error', () => {
            posterEl.hidden = true;
          });
        }
      } else {
        posterEl.hidden = true;
        posterEl.removeAttribute?.('src');
      }
    }

    if (runtimeEl) {
      if (runtimeMinutes !== null) {
        runtimeEl.textContent = `${runtimeMinutes}m`;
        runtimeEl.hidden = false;
      } else {
        runtimeEl.hidden = true;
        runtimeEl.textContent = '';
      }
    }

    if (trailerEl) {
      if (trailerUrl) {
        trailerEl.href = trailerUrl;
        trailerEl.hidden = false;
      } else {
        trailerEl.hidden = true;
        trailerEl.removeAttribute?.('href');
      }
    }

    containerEl.hidden = !posterUrl && runtimeMinutes === null && !trailerUrl;
  }

  function syncMediaShowcaseForItem(item, media, panelKey) {
    if (panelKey === 'winner') {
      applyMediaElements(
        {
          containerEl: els.winnerMediaCard,
          posterEl: els.winnerPosterImg,
          runtimeEl: els.winnerRuntimePill,
          trailerEl: els.winnerTrailerLink,
        },
        media,
        item?.title || '',
      );
    } else if (panelKey === 'modal') {
      applyMediaElements(
        {
          containerEl: els.watchModalMediaRow,
          posterEl: els.watchModalPosterImg,
          runtimeEl: els.watchModalRuntimePill,
          trailerEl: els.watchModalTrailerLink,
        },
        media,
        item?.title || '',
      );
    }

    if (activeNoteItem && item && activeNoteItem.id === item.id) {
      applyMediaElements(
        {
          containerEl: els.noteMediaRow,
          posterEl: els.notePosterImg,
          runtimeEl: els.noteRuntimeBadge,
          trailerEl: els.noteTrailerLink,
        },
        media,
        item.title,
      );
      if (els.noteMediaRow) {
        const hasMeta =
          Boolean(media?.runtimeMinutes) || Boolean(media?.trailerUrl && isSafeTrailerUrl(media.trailerUrl));
        els.noteMediaRow.hidden = !hasMeta;
      }
    }
  }

  async function loadAndRenderWatchPanel(item, containerEl, panelKey) {
    if (!item || !containerEl) return;
    const region = getWatchRegion();
    const seq = (panelRequestSeq[panelKey] || 0) + 1;
    panelRequestSeq[panelKey] = seq;
    activeWatchPanelItem[panelKey] = item;

    const cacheKey = `${item.id}:${region}`;
    const cached = apiAvailable ? getCachedWatchData(cacheKey) : null;
    if (cached) {
      syncMediaShowcaseForItem(item, cached.media || null, panelKey);
      renderWatchPanel(containerEl, cached);
      return;
    }

    if (apiAvailable) {
      containerEl.innerHTML = '';
      const loading = document.createElement('p');
      loading.className = 'watch-status-note';
      loading.textContent = `Checking ${region} watch availability…`;
      containerEl.append(loading);
    }

    const payload = await fetchWhereToWatch(item, region);

    if (seq !== panelRequestSeq[panelKey] || !containerEl.isConnected) return;
    if (panelKey === 'winner' && (!els.winnerModal?.open || currentWinnerId !== item.id)) return;
    if (panelKey === 'modal' && (!els.watchModal?.open || currentWatchModalItem?.id !== item.id)) return;
    if (getWatchRegion() !== region) return;

    syncMediaShowcaseForItem(item, payload.media || null, panelKey);
    renderWatchPanel(containerEl, payload);
  }

  function refreshVisibleWatchPanels() {
    if (els.winnerModal?.open) {
      const winnerItem = (currentWinnerId && catalogById.get(currentWinnerId)) || activeWatchPanelItem.winner;
      if (winnerItem && els.winnerWatchContent) {
        loadAndRenderWatchPanel(winnerItem, els.winnerWatchContent, 'winner');
      }
    }
    if (els.watchModal?.open && currentWatchModalItem && els.watchModalBody) {
      loadAndRenderWatchPanel(currentWatchModalItem, els.watchModalBody, 'modal');
    }
  }

  function syncServerClock(serverNow) {
    if (typeof serverNow === 'number' && Number.isFinite(serverNow)) {
      serverTimeOffsetMs = serverNow - Date.now();
    }
  }

  function nowServerMs() {
    return Date.now() + serverTimeOffsetMs;
  }

  function getActiveSessionRecord() {
    if (apiAvailable) {
      return sessionState.authenticated ? sessionState.session : null;
    }
    return offlinePreviewSession;
  }

  function applySessionResponse(data) {
    if (data?.authenticated && (data?.session || data?.supabaseUser || data?.user)) {
      const sbUser =
        data.supabaseUser ||
        data.user ||
        (data.authMode === 'supabase' && data.session
          ? { id: data.session.userId, email: data.session.email || data.session.id }
          : null);
      const nextMode = data.authMode === 'supabase' || Boolean(sbUser) ? 'supabase' : 'session';
      const normalizedSession =
        data.session ||
        (sbUser
          ? {
              id: sbUser.email,
              userId: sbUser.id,
              email: sbUser.email,
              authProvider: 'supabase',
              region: data.region || prefs.watchRegion,
              activeQueue: [],
              archived: [],
            }
          : null);
      sessionState = {
        authenticated: true,
        authMode: nextMode,
        supabaseUser: sbUser,
        session: normalizedSession,
      };
      if (nextMode === 'supabase' && (data.region || normalizedSession?.region)) {
        setWatchRegion(data.region || normalizedSession.region);
      }
      return;
    }
    sessionState = {
      authenticated: false,
      authMode: 'guest',
      supabaseUser: null,
      session: null,
    };
  }

  function clearPrivateViewState() {
    sessionState = { authenticated: false, authMode: 'guest', supabaseUser: null, session: null };
    adminPinToken = '';
    pendingSaveId = null;
    pendingEmailConfirmation = null;
    pendingEmailChange = null;
    currentWinnerId = null;
    guestExcludedIds.clear();
    showAuthViewWhileSignedIn = false;
    winnerDraftRating = null;
    archiveSortMode = 'recent';
    savingRatingIds.clear();
    openNoteEditorIds.clear();
    noteDraftById.clear();
    ratingErrorById.clear();
    if (els.recAdminPinInput) els.recAdminPinInput.value = '';
    if (els.authEmail) els.authEmail.value = '';
    if (els.authSessionId) els.authSessionId.value = '';
    if (els.authPassword) els.authPassword.value = '';
    if (els.authPasswordConfirm) els.authPasswordConfirm.value = '';
    if (els.winnerRatingNote) els.winnerRatingNote.value = '';
    if (els.winnerRatingStars) els.winnerRatingStars.innerHTML = '';
    if (els.winnerRatingBox) els.winnerRatingBox.hidden = true;
    setPasswordVisibility(false);
    renderSessionButton();
    renderQueueList();
    renderArchiveList();
    renderSecondaryDossier(getFilteredEligible().length);
  }

  async function apiJson(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const defaultHeaders =
      method === 'GET' || method === 'HEAD' ? {} : { 'Content-Type': 'application/json' };
    const res = await fetch(url, {
      ...options,
      credentials: 'same-origin',
      headers: {
        ...defaultHeaders,
        ...(options.headers || {}),
      },
    });

    const data = await res.json().catch(() => ({}));
    syncServerClock(data?.serverNow);

    const isProtectedSessionMutation =
      url.startsWith('/api/sessions/')
      && url !== '/api/sessions/login'
      && url !== '/api/sessions/register'
      && url !== '/api/sessions/me'
      && url !== '/api/sessions/logout';

    if (res.status === 401 && isProtectedSessionMutation) {
      clearPrivateViewState();
      renderPoolAndWheel(Boolean(activeRoom));
      openSessionModal('login', null, 'Your session expired or was signed out. Please sign in again.');
      const authErr = new Error(data?.error || 'Authentication required.');
      authErr.status = 401;
      authErr.handledAuth = true;
      throw authErr;
    }

    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    return data;
  }

  function formatReadout(item) {
    if (!item) return 'Ready to spin';
    return `${item.id} · ${item.title} (${item.year})`;
  }

  function updateProgramNote(item) {
    activeNoteItem = item || null;
    if (!item) {
      if (els.noteTitle) els.noteTitle.textContent = 'No Eligible Titles';
      if (els.noteMeta) els.noteMeta.textContent = 'Adjust filters or restore watched titles';
      if (els.noteSynopsis) els.noteSynopsis.textContent = '';
      if (els.programWatchBtn) {
        els.programWatchBtn.disabled = true;
        els.programWatchBtn.setAttribute('aria-label', 'Where to watch unavailable');
      }
      applyMediaElements(
        {
          containerEl: els.noteMediaRow,
          posterEl: els.notePosterImg,
          runtimeEl: els.noteRuntimeBadge,
          trailerEl: els.noteTrailerLink,
        },
        null,
      );
      if (els.noteMediaRow) els.noteMediaRow.hidden = true;
      return;
    }
    if (els.noteTitle) els.noteTitle.textContent = `${item.title} (${item.year})`;
    if (els.noteMeta) {
      const tierLabel = item.tier === 'underrated' ? 'Underrated' : 'Essential';
      const sub = item.subcategory || TYPE_LABELS[item.type] || 'Cinema';
      const friendSuffix = item.recommendedBy ? ` · Rec. by ${item.recommendedBy}` : '';
      els.noteMeta.textContent = `#${item.id} · ${sub} · ${tierLabel} · ${item.language}${friendSuffix}`;
    }
    if (els.noteSynopsis) {
      els.noteSynopsis.textContent = item.synopsis || '';
    }
    if (els.programWatchBtn) {
      els.programWatchBtn.disabled = false;
      els.programWatchBtn.setAttribute('aria-label', `Where to watch ${item.title}`);
    }
    const cachedMedia = mediaByItemId.get(item.id) || null;
    applyMediaElements(
      {
        containerEl: els.noteMediaRow,
        posterEl: els.notePosterImg,
        runtimeEl: els.noteRuntimeBadge,
        trailerEl: els.noteTrailerLink,
      },
      cachedMedia,
      item.title,
    );
    if (els.noteMediaRow) {
      const hasMeta =
        Boolean(cachedMedia?.runtimeMinutes) ||
        Boolean(cachedMedia?.trailerUrl && isSafeTrailerUrl(cachedMedia.trailerUrl));
      els.noteMediaRow.hidden = !hasMeta;
    }
  }

  const wheel = createWheel(els.wheelShell, {
    onTick(item) {
      const now = performance.now();
      if (now - lastTickSoundAt > 24) {
        sound.playTick();
        lastTickSoundAt = now;
      }
      if (item && els.needleText) {
        els.needleText.textContent = formatReadout(item);
      }
    },
    onHover(item) {
      if (wheel.isSpinning()) return;
      const target = item || wheel.getActiveSlice();
      if (els.needleText && target) {
        els.needleText.textContent = formatReadout(target);
      }
      if (target) updateProgramNote(target);
    },
    onClapper(angleDeg) {
      els.wheelPointer?.style.setProperty('--clapper-angle', `${angleDeg.toFixed(2)}deg`);
    },
    onSpinStateChange(isSpinning) {
      els.wheelShell?.classList.toggle('spinning', isSpinning);
    },
  });

  function reconcileOfflineExpired(nowMs = nowServerMs()) {
    if (apiAvailable || !offlinePreviewSession) return false;
    const stillActive = [];
    const newlyWatched = [];
    const watchedIds = new Set(offlinePreviewSession.archived.map((e) => e.id));

    for (const entry of offlinePreviewSession.activeQueue) {
      if (entry.expiresAt <= nowMs) {
        if (!watchedIds.has(entry.id)) {
          watchedIds.add(entry.id);
          newlyWatched.push({
            id: entry.id,
            selectedAt: entry.selectedAt,
            expiredAt: nowMs,
            archivedReason: 'expired_24h',
          });
        }
      } else {
        stillActive.push(entry);
      }
    }

    if (newlyWatched.length > 0) {
      offlinePreviewSession.activeQueue = stillActive;
      offlinePreviewSession.archived = [...newlyWatched, ...offlinePreviewSession.archived];
      return true;
    }
    return false;
  }

  function cryptoRandomInt(maxExclusive) {
    if (maxExclusive <= 1) return 0;
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
    let value;
    do {
      crypto.getRandomValues(arr);
      value = arr[0];
    } while (value >= limit);
    return value % maxExclusive;
  }

  function generatePrivateSessionId() {
    const bytes = new Uint8Array(3);
    crypto.getRandomValues(bytes);
    const prefix = ID_PREFIXES[bytes[0] % ID_PREFIXES.length];
    const hex = Array.from(bytes.slice(1))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `${prefix}-${hex}`;
  }

  function sampleUniform(items, count) {
    if (items.length <= count) return [...items];
    const copy = [...items];
    for (let i = copy.length - 1; i > copy.length - 1 - count; i -= 1) {
      const j = cryptoRandomInt(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(copy.length - count);
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
  }

  function getActiveSourceItems() {
    return wheelScope === 'recommended' ? recommendedCatalogItems : normalCatalogItems;
  }

  function matchesDecadeFilter(yearStr, decade) {
    if (!decade || decade === 'all') return true;
    const match = String(yearStr || '').match(/(?:^|[^\d])(\d{4})(?:[^\d]|$)/);
    if (!match) return false;
    const year = Number.parseInt(match[1], 10);
    if (!Number.isInteger(year)) return false;
    if (decade === 'pre90s') return year < 1990;
    if (decade === '90s') return year >= 1990 && year <= 1999;
    if (decade === '00s') return year >= 2000 && year <= 2009;
    if (decade === '10s') return year >= 2010 && year <= 2019;
    if (decade === '20s') return year >= 2020;
    return false;
  }

  function matchesLanguageFilter(languageStr, language) {
    if (!language || language === 'all') return true;
    const raw = String(languageStr || '');
    const isPureEnglish = !/subtitles/i.test(raw) && /english/i.test(raw);
    return language === 'english' ? isPureEnglish : !isPureEnglish;
  }

  function getFilteredEligible() {
    const session = getActiveSessionRecord();
    const excluded = activeRoom
      ? new Set()
      : session
        ? new Set([
            ...session.activeQueue.map((e) => e.id),
            ...session.archived.map((e) => e.id),
          ])
        : guestExcludedIds;
    const query = activeFilters.search.trim().toLowerCase();
    const sourceItems = getActiveSourceItems();

    return sourceItems.filter((item) => {
      if (excluded.has(item.id)) return false;
      if (!activeFilters.types.includes(item.type)) return false;
      if (!activeFilters.tiers.includes(item.tier)) return false;
      if (activeFilters.subcategory !== 'all' && item.subcategory !== activeFilters.subcategory) return false;
      if (!matchesDecadeFilter(item.year, activeFilters.decade)) return false;
      if (!matchesLanguageFilter(item.language, activeFilters.language)) return false;
      if (query) {
        const hay = `${item.title} ${item.year} ${item.language} ${item.synopsis} ${item.subcategory} ${item.recommendedBy || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }

  function populateRecSubcategoryDatalist() {
    if (!els.recSubcategoryDatalist) return;
    const subs = Array.isArray(catalog.subcategories) ? catalog.subcategories : [];
    els.recSubcategoryDatalist.innerHTML = '';
    for (const sub of subs) {
      const opt = document.createElement('option');
      opt.value = sub;
      els.recSubcategoryDatalist.append(opt);
    }
  }

  function applyCatalogAndRecommendations(catData, recData = null) {
    normalCatalogItems = Array.isArray(catData?.items) ? catData.items : [];
    recommendedCatalogItems = Array.isArray(catData?.recommendedItems) ? catData.recommendedItems : [];
    catalog = {
      ...(catData || {}),
      items: normalCatalogItems,
      recommendedItems: recommendedCatalogItems,
      subcategories: Array.isArray(catData?.subcategories) ? catData.subcategories : [],
    };

    if (recData && typeof recData === 'object') {
      recommendationsState = {
        pending: Array.isArray(recData.pending) ? recData.pending : [],
        active: Array.isArray(recData.active) ? recData.active : [],
        suppressedCatalogIds: Array.isArray(recData.suppressedCatalogIds) ? recData.suppressedCatalogIds : [],
        retired: Array.isArray(recData.retired) ? recData.retired : [],
        quota: Number.isFinite(recData.quota) ? recData.quota : 5,
        batchWindowStartedAt: Number.isFinite(recData.batchWindowStartedAt) ? recData.batchWindowStartedAt : null,
        lastSyncedAt: Number.isFinite(recData.lastSyncedAt) ? recData.lastSyncedAt : null,
        geminiConfigured: Boolean(recData.geminiConfigured),
        adminPinRequired: Boolean(recData.adminPinRequired),
      };
    } else if (catData?.recommendationsMeta) {
      const meta = catData.recommendationsMeta;
      recommendationsState = {
        ...recommendationsState,
        quota: Number.isFinite(meta.quota) ? meta.quota : recommendationsState.quota,
        batchWindowStartedAt: Number.isFinite(meta.batchWindowStartedAt) ? meta.batchWindowStartedAt : null,
        lastSyncedAt: Number.isFinite(meta.lastSyncedAt) ? meta.lastSyncedAt : null,
      };
    }

    const byId = new Map();
    for (const item of normalCatalogItems) byId.set(item.id, item);
    for (const item of recommendationsState.retired || []) byId.set(item.id, item);
    for (const item of recommendedCatalogItems) byId.set(item.id, item);
    catalogById = byId;

    populateRecSubcategoryDatalist();

    if (wheelScope === 'recommended' && recommendedCatalogItems.length === 0) {
      wheelScope = 'all';
      showToast('Recommended wheel locked — no active picks remaining.');
    }
  }

  function renderRecommendedNavControls() {
    const activeCount = recommendedCatalogItems.length;
    const pendingCount = Array.isArray(recommendationsState.pending)
      ? recommendationsState.pending.length
      : 0;
    const quota = Number.isFinite(recommendationsState.quota) ? recommendationsState.quota : 5;
    const unlocked = apiAvailable && activeCount > 0 && !isRoomGuest();

    if (els.recommendedModeCount) {
      els.recommendedModeCount.textContent = String(activeCount);
    }
    if (els.recommendedModeBtn) {
      els.recommendedModeBtn.disabled = !unlocked;
      els.recommendedModeBtn.setAttribute('aria-pressed', String(unlocked && wheelScope === 'recommended'));
      els.recommendedModeBtn.title = isRoomGuest()
        ? 'Room Host controls Watch Room filters'
        : !apiAvailable
          ? 'Start local server (npm start) to use Friend Recommendations'
          : activeCount === 0
            ? 'Add & sync at least 1 friend recommendation to unlock'
            : wheelScope === 'recommended'
              ? 'Showing Friend Recommendations only — click to return to full catalog'
              : 'Click to spin Friend Recommendations only';
    }
    if (els.addMoviePendingBadge) {
      els.addMoviePendingBadge.hidden = pendingCount === 0;
      els.addMoviePendingBadge.textContent = `${pendingCount}/${quota}`;
    }
  }

  function renderMuteButton() {
    const muted = sound.isMuted();
    if (!els.muteBtn) return;
    els.muteBtn.setAttribute('aria-pressed', String(muted));
    els.muteBtn.setAttribute('aria-label', muted ? 'Unmute wheel sound effects' : 'Mute wheel sound effects');
    const lbl = els.muteBtn.querySelector('.sound-label');
    if (lbl) lbl.textContent = muted ? 'Muted' : 'Sound On';
  }

  function renderSessionButton() {
    if (!els.sessionBtn) return;
    const labelSpan = els.sessionBtn.querySelector('.session-btn-label') || els.sessionBtn;
    if (!apiAvailable && onlineMode) {
      labelSpan.textContent = 'Offline Preview';
      els.sessionBtn.title = 'Offline Preview · Server required for Private Sessions';
      return;
    }
    if (sessionState.authenticated && sessionState.session) {
      if (sessionState.authMode === 'supabase') {
        const emailLabel = sessionState.supabaseUser?.email || sessionState.session.email || sessionState.session.id;
        labelSpan.textContent = emailLabel;
        els.sessionBtn.title = `Signed in as ${emailLabel}`;
      } else {
        labelSpan.textContent = `Session: ${sessionState.session.id}`;
        els.sessionBtn.title = `Signed in as ${sessionState.session.id}`;
      }
      return;
    }
    labelSpan.textContent = publicConfig.supabaseConfigured ? 'Sign In' : 'Private · Sign In';
    els.sessionBtn.title = publicConfig.supabaseConfigured
      ? 'Sign in with Email or a private Session ID'
      : 'Sign in or create a private Session ID';
  }

  function renderPoolFilterButtons() {
    if (!els.filterPools) return;
    const allSelected = ALL_TYPES.every((t) => activeFilters.types.includes(t));
    els.poolAllBtn?.classList.toggle('active', allSelected);
    els.poolAllBtn?.setAttribute('aria-pressed', String(allSelected));

    for (const btn of els.filterPools.querySelectorAll('button[data-type]')) {
      const isActive = activeFilters.types.includes(btn.dataset.type);
      btn.classList.toggle('is-selected', !allSelected && isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    for (const btn of els.filterTiers?.querySelectorAll('button[data-tier]') || []) {
      const isActive = activeFilters.tiers.includes(btn.dataset.tier);
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    for (const btn of els.filterDecade?.querySelectorAll('button[data-decade]') || []) {
      const isActive = activeFilters.decade === btn.dataset.decade;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    for (const btn of els.filterLanguage?.querySelectorAll('button[data-language]') || []) {
      const isActive = activeFilters.language === btn.dataset.language;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  function createLockedLedgerCard() {
    const card = document.createElement('li');
    card.className = 'ledger-locked-card';

    const head = document.createElement('div');
    head.className = 'ledger-locked-head';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'ledger-lock-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.85');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const rect = document.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', '4.5');
    rect.setAttribute('y', '10.5');
    rect.setAttribute('width', '15');
    rect.setAttribute('height', '10');
    rect.setAttribute('rx', '2');

    const shackle = document.createElementNS(svgNS, 'path');
    shackle.setAttribute('d', 'M8 10.5V7.5a4 4 0 0 1 8 0v3');

    const keyhole = document.createElementNS(svgNS, 'circle');
    keyhole.setAttribute('cx', '12');
    keyhole.setAttribute('cy', '15.5');
    keyhole.setAttribute('r', '1.1');
    keyhole.setAttribute('fill', 'currentColor');
    keyhole.setAttribute('stroke', 'none');

    svg.append(rect, shackle, keyhole);

    const heading = document.createElement('h3');
    heading.className = 'ledger-locked-title';
    heading.textContent = 'Private Ledger Locked';
    head.append(svg, heading);

    const copy = document.createElement('p');
    copy.className = 'ledger-locked-copy';
    copy.textContent = 'Sign in or create a private Session ID to save your 24-hour watchlist, watched history, and ratings.';

    const cta = document.createElement('button');
    cta.type = 'button';
    cta.className = 'ledger-locked-btn';
    cta.textContent = 'Sign In / Create Session';
    cta.addEventListener('click', () => openSessionModal('login'));

    card.append(head, copy, cta);
    return card;
  }

  function createWatchRowButton(item) {
    const watchBtn = document.createElement('button');
    watchBtn.type = 'button';
    watchBtn.className = 'btn-row-watch';
    watchBtn.dataset.action = 'watch';
    watchBtn.textContent = 'Watch';
    watchBtn.setAttribute('aria-label', `Where to watch ${item.title}`);
    watchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openWatchModal(item);
    });
    return watchBtn;
  }

  function renderQueueList() {
    if (!onlineMode || !els.queueList) return;
    const session = getActiveSessionRecord();
    if (!session) {
      motion.animateCount(els.queueCount, 0);
      els.queueList.innerHTML = '';
      els.queueList.append(createLockedLedgerCard());
      return;
    }

    const entries = session.activeQueue;
    motion.animateCount(els.queueCount, entries.length);
    els.queueList.innerHTML = '';

    if (entries.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'ledger-row ledger-empty';
      empty.textContent = 'No titles currently watching. Spin the wheel to cue tonight’s screening.';
      els.queueList.append(empty);
      return;
    }

    const now = nowServerMs();
    entries.forEach((entry, idx) => {
      const item = catalogById.get(entry.id);
      if (!item) return;
      const li = document.createElement('li');
      li.className = 'ledger-row';
      li.dataset.itemId = entry.id;

      const num = document.createElement('span');
      num.className = 'ledger-num tabular';
      num.textContent = String(idx + 1).padStart(2, '0');

      const main = document.createElement('div');
      main.className = 'ledger-main';
      const title = document.createElement('h3');
      title.className = 'ledger-title';
      title.textContent = `${item.title} · ${item.year}`;

      const barWrap = document.createElement('div');
      barWrap.className = 'ledger-bar-wrap';
      const track = document.createElement('div');
      track.className = 'progress-track';
      const fill = document.createElement('div');
      fill.className = 'progress-fill';
      fill.dataset.progressId = entry.id;
      const remaining = Math.max(0, entry.expiresAt - now);
      const ratio = Math.max(0, Math.min(1, remaining / DAY_MS));
      fill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      track.append(fill);

      const timer = document.createElement('span');
      timer.className = 'ledger-timer tabular';
      timer.dataset.countdownId = entry.id;
      timer.textContent = formatDuration(remaining);
      barWrap.append(track, timer);
      main.append(title, barWrap);

      const actions = document.createElement('div');
      actions.className = 'ledger-actions';
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn-ledger';
      restoreBtn.dataset.action = 'restore';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', () => handleRestore(entry.id, li));

      const watchedBtn = document.createElement('button');
      watchedBtn.type = 'button';
      watchedBtn.className = 'btn-ledger';
      watchedBtn.dataset.action = 'watched';
      watchedBtn.textContent = 'Mark Watched';
      watchedBtn.addEventListener('click', () => handleMarkWatched(entry.id, li));

      actions.append(createWatchRowButton(item), restoreBtn, watchedBtn);
      li.append(num, main, actions);
      els.queueList.append(li);
    });
  }

  function createStarSvg(className = 'star-svg') {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute(
      'd',
      'M12 2.4l2.92 5.92 6.53.95-4.72 4.6 1.11 6.5L12 17.3l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.4z',
    );
    svg.append(path);
    return svg;
  }

  function createStarRatingControl({
    currentRating = null,
    label = 'Rating',
    compact = false,
    disabled = false,
    onRate,
  } = {}) {
    let selectedRating =
      Number.isInteger(currentRating) && currentRating >= 1 && currentRating <= 5 ? currentRating : null;

    const wrap = document.createElement('div');
    wrap.className = compact ? 'star-rating star-rating--compact' : 'star-rating';
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', label);

    const buttons = [];

    const syncButtons = (previewScore = 0) => {
      const filledLimit = selectedRating || 0;
      buttons.forEach((btn, idx) => {
        const score = idx + 1;
        btn.classList.toggle('is-filled', score <= filledLimit);
        btn.classList.toggle('is-preview', previewScore > 0 && score <= previewScore);
        btn.setAttribute('aria-pressed', String(selectedRating === score));
        btn.setAttribute(
          'aria-label',
          selectedRating === score
            ? `Clear ${score}-star rating`
            : `Rate ${score} of 5 stars`,
        );
      });
    };

    for (let score = 1; score <= 5; score += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = compact ? 'star-btn star-btn--compact' : 'star-btn';
      btn.dataset.score = String(score);
      btn.disabled = Boolean(disabled);
      btn.append(createStarSvg('star-svg'));

      btn.addEventListener('mouseenter', () => {
        if (!btn.disabled) syncButtons(score);
      });

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.disabled) return;
        const nextScore = selectedRating === score ? null : score;
        selectedRating = nextScore;
        syncButtons(0);
        if (nextScore !== null) {
          motion.animateStarSelection(wrap, nextScore);
        }
        if (typeof onRate === 'function') {
          onRate(nextScore, score);
        }
      });

      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const currentIndex = score - 1;
        const nextIndex =
          e.key === 'ArrowRight'
            ? Math.min(buttons.length - 1, currentIndex + 1)
            : Math.max(0, currentIndex - 1);
        buttons[nextIndex]?.focus();
      });

      buttons.push(btn);
      wrap.append(btn);
    }

    wrap.addEventListener('mouseleave', () => syncButtons(0));
    syncButtons(0);
    return wrap;
  }

  function computeArchiveStats(archived = []) {
    const total = archived.length;
    const ratedEntries = archived.filter(
      (entry) => Number.isInteger(entry.rating) && entry.rating >= 1 && entry.rating <= 5,
    );
    const ratedCount = ratedEntries.length;
    const avg =
      ratedCount > 0
        ? ratedEntries.reduce((sum, entry) => sum + entry.rating, 0) / ratedCount
        : null;
    return {
      total,
      ratedCount,
      avgText: avg !== null ? avg.toFixed(1) : null,
    };
  }

  function renderAvgRatingValue(el, session) {
    if (!el) return;
    el.innerHTML = '';
    if (!session) {
      el.textContent = 'Locked';
      return;
    }
    const stats = computeArchiveStats(session.archived);
    if (stats.avgText === null) {
      el.textContent = '—';
      return;
    }
    el.append(createStarSvg('stat-star-svg'), document.createTextNode(stats.avgText));
  }

  function updateArchiveSortButtons() {
    const isTop = archiveSortMode === 'top_rated';
    els.archiveSortRecent?.classList.toggle('is-active', !isTop);
    els.archiveSortRecent?.setAttribute('aria-pressed', String(!isTop));
    els.archiveSortTop?.classList.toggle('is-active', isTop);
    els.archiveSortTop?.setAttribute('aria-pressed', String(isTop));
  }

  function renderArchiveList() {
    if (!onlineMode || !els.archiveList) return;
    const session = getActiveSessionRecord();
    if (!session) {
      if (els.archiveToolbar) els.archiveToolbar.hidden = true;
      if (els.archiveRatingSummary) els.archiveRatingSummary.innerHTML = '';
      updateArchiveSortButtons();
      motion.animateCount(els.archiveCount, 0);
      els.archiveList.innerHTML = '';
      els.archiveList.append(createLockedLedgerCard());
      return;
    }

    const entries = session.archived;
    motion.animateCount(els.archiveCount, entries.length);
    els.archiveList.innerHTML = '';

    if (entries.length === 0) {
      if (els.archiveToolbar) els.archiveToolbar.hidden = true;
      if (els.archiveRatingSummary) els.archiveRatingSummary.innerHTML = '';
      const empty = document.createElement('li');
      empty.className = 'ledger-row ledger-empty';
      empty.textContent = 'No watched titles recorded in this session yet.';
      els.archiveList.append(empty);
      return;
    }

    const stats = computeArchiveStats(entries);
    if (els.archiveToolbar) els.archiveToolbar.hidden = false;
    updateArchiveSortButtons();
    if (els.archiveRatingSummary) {
      els.archiveRatingSummary.innerHTML = '';
      if (stats.ratedCount > 0) {
        els.archiveRatingSummary.append(
          createStarSvg('summary-star-svg'),
          document.createTextNode(`Rated ${stats.ratedCount}/${stats.total} · Avg ${stats.avgText}`),
        );
      } else {
        els.archiveRatingSummary.textContent = `${stats.total} Watched · Click stars to rate`;
      }
    }

    const sortedEntries =
      archiveSortMode === 'top_rated'
        ? [...entries].sort((a, b) => {
            const aRating = Number.isInteger(a.rating) && a.rating >= 1 && a.rating <= 5 ? a.rating : 0;
            const bRating = Number.isInteger(b.rating) && b.rating >= 1 && b.rating <= 5 ? b.rating : 0;
            if (aRating !== bRating) return bRating - aRating;
            return (b.expiredAt || 0) - (a.expiredAt || 0);
          })
        : entries;

    sortedEntries.forEach((entry, idx) => {
      const item = catalogById.get(entry.id);
      if (!item) return;
      const li = document.createElement('li');
      li.className = 'ledger-row';
      li.dataset.itemId = entry.id;

      const num = document.createElement('span');
      num.className = 'ledger-num tabular';
      num.textContent = String(idx + 1).padStart(2, '0');

      const main = document.createElement('div');
      main.className = 'ledger-main';
      const title = document.createElement('h3');
      title.className = 'ledger-title';
      title.textContent = `${item.title} · ${item.year}`;
      main.append(title);

      const isSaving = savingRatingIds.has(entry.id);
      const isNoteOpen = openNoteEditorIds.has(entry.id);
      const hasRating = Number.isInteger(entry.rating) && entry.rating >= 1 && entry.rating <= 5;
      const savedNote = typeof entry.ratingNote === 'string' ? entry.ratingNote.trim() : '';
      const hasNote = savedNote.length > 0;

      const ratingRow = document.createElement('div');
      ratingRow.className = 'watched-rating-row';

      const starControl = createStarRatingControl({
        currentRating: hasRating ? entry.rating : null,
        label: `Rate ${item.title}`,
        compact: true,
        disabled: isSaving,
        onRate: (nextScore, clickedScore) => {
          handleRateEntry(
            entry.id,
            { rating: nextScore, note: savedNote },
            { animateStars: nextScore !== null, focusStarScore: clickedScore },
          );
        },
      });

      const scoreBadge = document.createElement('span');
      scoreBadge.className = hasRating ? 'watched-score-badge tabular is-rated' : 'watched-score-badge tabular';
      scoreBadge.textContent = hasRating ? `${entry.rating}/5` : 'Unrated';

      const noteToggleBtn = document.createElement('button');
      noteToggleBtn.type = 'button';
      noteToggleBtn.className = 'btn-note-toggle';
      noteToggleBtn.disabled = isSaving;
      noteToggleBtn.textContent = isNoteOpen ? 'Close Note' : hasNote ? 'Edit Note' : 'Add Note';
      noteToggleBtn.setAttribute('aria-expanded', String(isNoteOpen));
      noteToggleBtn.addEventListener('click', () => {
        if (openNoteEditorIds.has(entry.id)) {
          openNoteEditorIds.delete(entry.id);
          noteDraftById.delete(entry.id);
          ratingErrorById.delete(entry.id);
          renderArchiveList();
        } else {
          openNoteEditorIds.add(entry.id);
          noteDraftById.set(entry.id, savedNote);
          ratingErrorById.delete(entry.id);
          renderArchiveList();
          const inputEl = els.archiveList?.querySelector(
            `[data-item-id="${entry.id}"] .watched-note-input`,
          );
          inputEl?.focus();
        }
      });

      ratingRow.append(starControl, scoreBadge, noteToggleBtn);
      main.append(ratingRow);

      if (hasNote && !isNoteOpen) {
        const quote = document.createElement('p');
        quote.className = 'watched-note-quote';
        quote.textContent = `“${savedNote}”`;
        main.append(quote);
      }

      if (isNoteOpen) {
        const form = document.createElement('form');
        form.className = 'watched-note-form';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'watched-note-input';
        input.maxLength = 240;
        input.placeholder = 'Brief screening note (max 240 chars)';
        input.setAttribute('aria-label', `Screening note for ${item.title}`);
        input.value = noteDraftById.has(entry.id) ? noteDraftById.get(entry.id) : savedNote;
        input.disabled = isSaving;
        input.addEventListener('input', () => {
          noteDraftById.set(entry.id, input.value);
        });

        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'watched-note-btn watched-note-btn--save';
        saveBtn.disabled = isSaving;
        saveBtn.textContent = isSaving ? 'Saving…' : 'Save';

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'watched-note-btn';
        clearBtn.dataset.noteClear = 'true';
        clearBtn.disabled = isSaving || (!hasNote && !input.value.trim());
        clearBtn.textContent = 'Clear';
        clearBtn.setAttribute('aria-label', `Clear screening note for ${item.title}`);
        clearBtn.addEventListener('click', () => {
          handleRateEntry(
            entry.id,
            { rating: hasRating ? entry.rating : null, note: '' },
            { closeNoteEditorOnSuccess: true },
          );
        });

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'watched-note-btn';
        cancelBtn.disabled = isSaving;
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          openNoteEditorIds.delete(entry.id);
          noteDraftById.delete(entry.id);
          ratingErrorById.delete(entry.id);
          renderArchiveList();
        });

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const nextNote = input.value.trim().slice(0, 240);
          handleRateEntry(
            entry.id,
            { rating: hasRating ? entry.rating : null, note: nextNote },
            { closeNoteEditorOnSuccess: true },
          );
        });

        form.append(input, saveBtn, clearBtn, cancelBtn);
        main.append(form);
      }

      const rowError = ratingErrorById.get(entry.id);
      if (rowError) {
        const errEl = document.createElement('p');
        errEl.className = 'watched-inline-error';
        errEl.setAttribute('role', 'alert');
        errEl.textContent = rowError;
        main.append(errEl);
      }

      const actions = document.createElement('div');
      actions.className = 'ledger-actions';
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn-ledger';
      restoreBtn.dataset.action = 'restore';
      restoreBtn.textContent = 'Restore';
      restoreBtn.addEventListener('click', () => handleRestore(entry.id, li));
      actions.append(createWatchRowButton(item), restoreBtn);

      li.append(num, main, actions);
      els.archiveList.append(li);
    });
  }

  function renderBrowseList(eligible) {
    if (!onlineMode || !els.browseList) return;
    motion.animateCount(els.browseCount, eligible.length);
    els.browseList.innerHTML = '';

    if (eligible.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'ledger-row ledger-empty';
      empty.textContent = 'No titles match active filters.';
      els.browseList.append(empty);
      return;
    }

    const slice = eligible.slice(0, 80);
    for (const item of slice) {
      const li = document.createElement('li');
      li.className = 'ledger-row';
      li.dataset.selectable = 'true';
      li.tabIndex = 0;
      const num = document.createElement('span');
      num.className = 'ledger-num tabular';
      num.textContent = item.id;
      const main = document.createElement('div');
      main.className = 'ledger-main';
      const title = document.createElement('h3');
      title.className = 'ledger-title';
      title.textContent = `${item.title} · ${item.year}`;
      main.append(title);
      const actions = document.createElement('div');
      actions.className = 'ledger-actions';
      actions.append(createWatchRowButton(item));
      li.append(num, main, actions);

      const inspectItem = () => {
        if (els.needleText) els.needleText.textContent = formatReadout(item);
        updateProgramNote(item);
      };
      li.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        inspectItem();
      });
      li.addEventListener('keydown', (e) => {
        if (e.target !== li) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          inspectItem();
        }
      });
      els.browseList.append(li);
    }
  }

  function syncSubcategoryTriggerLabel() {
    if (!els.subcategoryTriggerLabel || !els.filterSubcategory) return;
    const selectedOpt = els.filterSubcategory.selectedOptions?.[0];
    els.subcategoryTriggerLabel.textContent = selectedOpt ? selectedOpt.textContent : 'All Subcategories';
  }

  function renderSubcategoryMenu(filterText = '') {
    if (!els.subcategoryOptionsList || !els.filterSubcategory) return;
    const query = filterText.trim().toLowerCase();
    const options = Array.from(els.filterSubcategory.options);
    const current = els.filterSubcategory.value || 'all';
    els.subcategoryOptionsList.innerHTML = '';

    const matched = query
      ? options.filter((opt) => opt.textContent.toLowerCase().includes(query))
      : options;

    if (matched.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'subcategory-empty';
      empty.textContent = 'No matching genres';
      els.subcategoryOptionsList.append(empty);
      return;
    }

    const svgNS = 'http://www.w3.org/2000/svg';
    for (const opt of matched) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = opt.value === current ? 'subcategory-option is-selected' : 'subcategory-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(opt.value === current));
      btn.dataset.value = opt.value;

      const label = document.createElement('span');
      label.textContent = opt.textContent;

      const check = document.createElementNS(svgNS, 'svg');
      check.setAttribute('class', 'subcategory-option-check');
      check.setAttribute('viewBox', '0 0 16 16');
      check.setAttribute('fill', 'none');
      check.setAttribute('stroke', 'currentColor');
      check.setAttribute('stroke-width', '2');
      check.setAttribute('stroke-linecap', 'round');
      check.setAttribute('stroke-linejoin', 'round');
      check.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', 'M3.5 8.5L6.5 11.5L12.5 4.5');
      check.append(path);

      btn.append(label, check);
      btn.addEventListener('click', () => {
        if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
        els.filterSubcategory.value = opt.value;
        activeFilters.subcategory = opt.value || 'all';
        syncSubcategoryTriggerLabel();
        closeSubcategoryPopover();
        renderPoolAndWheel(false);
        motion.animateFilterChange(els.wheelShell);
        scheduleHostRoomFilterSync(true);
      });
      li.append(btn);
      els.subcategoryOptionsList.append(li);
    }
  }

  function openSubcategoryPopover() {
    if (!els.subcategoryPopover || !els.subcategoryTriggerBtn) return;
    if (els.subcategoryFilterInput) els.subcategoryFilterInput.value = '';
    renderSubcategoryMenu('');
    els.subcategoryPopover.hidden = false;
    els.subcategoryTriggerBtn.setAttribute('aria-expanded', 'true');
    if (global.gsap) {
      global.gsap.fromTo(
        els.subcategoryPopover,
        { opacity: 0, y: -6, scale: 0.98 },
        { opacity: 1, y: 0, scale: 1, duration: 0.2, ease: 'power3.out', clearProps: 'transform' },
      );
    }
    els.subcategoryFilterInput?.focus();
  }

  function closeSubcategoryPopover() {
    if (!els.subcategoryPopover || !els.subcategoryTriggerBtn || els.subcategoryPopover.hidden) return;
    els.subcategoryPopover.hidden = true;
    els.subcategoryTriggerBtn.setAttribute('aria-expanded', 'false');
  }

  function populateSubcategories() {
    if (!els.filterSubcategory) return;
    const subs = Array.isArray(catalog.subcategories) ? catalog.subcategories : [];
    const current = activeFilters.subcategory;
    els.filterSubcategory.innerHTML = '';
    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = `All Subcategories (${subs.length})`;
    els.filterSubcategory.append(allOpt);
    for (const sub of subs) {
      const opt = document.createElement('option');
      opt.value = sub;
      opt.textContent = sub;
      els.filterSubcategory.append(opt);
    }
    if (current !== 'all' && !subs.includes(current)) {
      activeFilters.subcategory = 'all';
    }
    els.filterSubcategory.value = subs.includes(current) ? current : 'all';
    syncSubcategoryTriggerLabel();
    renderSubcategoryMenu(els.subcategoryFilterInput?.value || '');
  }

  function renderSecondaryDossier(eligibleCount) {
    const session = getActiveSessionRecord();
    if (els.dossierSessionName) {
      if (!apiAvailable && onlineMode) {
        els.dossierSessionName.textContent = 'Offline Preview · Server required for Private Sessions';
      } else if (session) {
        els.dossierSessionName.textContent =
          sessionState.authMode === 'supabase'
            ? `Email Account: ${sessionState.supabaseUser?.email || session.email || session.id}`
            : `Private Session: ${session.id}`;
      } else {
        els.dossierSessionName.textContent = 'Guest Mode (Signed Out)';
      }
    }

    if (els.dossierWatchingCount) {
      els.dossierWatchingCount.textContent = session ? String(session.activeQueue.length) : 'Locked';
    }
    if (els.dossierWatchedCount) {
      els.dossierWatchedCount.textContent = session ? String(session.archived.length) : 'Locked';
    }
    renderAvgRatingValue(els.dossierAvgRating, session);
    if (els.dossierEligibleCount && eligibleCount !== undefined) {
      els.dossierEligibleCount.textContent = String(eligibleCount);
    }
    if (els.openSessionDrawerBtn) {
      if (!apiAvailable && onlineMode) {
        els.openSessionDrawerBtn.textContent = 'Offline Preview';
      } else if (session) {
        els.openSessionDrawerBtn.textContent =
          sessionState.authMode === 'supabase' ? 'Account & Region' : 'Session & Region';
      } else {
        els.openSessionDrawerBtn.textContent = 'Sign In / Create Session';
      }
    }
    if (els.restoreAllWatchedBtn) {
      els.restoreAllWatchedBtn.disabled = !onlineMode || !session || session.archived.length === 0 || mutationInFlight;
    }

    if (els.poolSummaryReadout && onlineMode && eligibleCount !== undefined) {
      const poolText =
        activeFilters.types.length === ALL_TYPES.length
          ? 'all media pools'
          : activeFilters.types.map((t) => TYPE_LABELS[t] || t).join(', ');
      const tierText =
        activeFilters.tiers.length === ALL_TIERS.length
          ? 'Underrated & Essentials'
          : activeFilters.tiers.map((t) => (t === 'underrated' ? 'Underrated' : 'Essential')).join(', ');
      const subText = activeFilters.subcategory === 'all' ? 'all genres' : activeFilters.subcategory;
      const eraText = activeFilters.decade === 'all' ? '' : ` · ${activeFilters.decade}`;
      const langText = activeFilters.language === 'all' ? '' : ` · ${activeFilters.language}`;
      const scopePrefix = wheelScope === 'recommended' ? 'Friend Recommendations Only · ' : '';
      els.poolSummaryReadout.textContent = `${scopePrefix}${eligibleCount} eligible titles across ${poolText} · ${tierText} · ${subText}${eraText}${langText}.`;
    }

    els.modeSampleBtn?.classList.toggle('active', wheelMode === 'sample');
    els.modeSampleBtn?.setAttribute('aria-pressed', String(wheelMode === 'sample'));
    els.modeFullBtn?.classList.toggle('active', wheelMode === 'full');
    els.modeFullBtn?.setAttribute('aria-pressed', String(wheelMode === 'full'));
    els.modeKnockoutBtn?.classList.toggle('active', wheelMode === 'knockout');
    els.modeKnockoutBtn?.setAttribute('aria-pressed', String(wheelMode === 'knockout'));
  }

  function renderMediumBreakdown() {
    if (!onlineMode || !els.mediumIndexGrid) return;
    const headingEl = document.querySelector('#catalog-index .index-heading');
    if (headingEl) {
      headingEl.textContent = apiAvailable
        ? `Curated Archive by Repertory Medium (${catalog.items.length} Selections)`
        : `Curated Archive by Repertory Medium (${catalog.items.length} Offline Preview Titles)`;
    }
    for (const countEl of els.mediumIndexGrid.querySelectorAll('[data-count-type]')) {
      const typeKey = countEl.dataset.countType;
      const rowBtn = countEl.closest('button[data-jump-type]');
      const items = catalog.items.filter((i) => i.type === typeKey);
      if (items.length === 0) {
        countEl.textContent = '0 Titles in offline preview';
        if (rowBtn) rowBtn.disabled = true;
      } else {
        const und = items.filter((i) => i.tier === 'underrated').length;
        const ess = items.filter((i) => i.tier === 'essential').length;
        countEl.textContent = `${items.length} Titles · ${und} Underrated / ${ess} Essential`;
        if (rowBtn) rowBtn.disabled = isRoomGuest();
      }
    }
  }

  function drawKnockoutBracket(eligible) {
    const finalists = eligible.length <= 5 ? [...eligible] : sampleUniform(eligible, 5);
    knockoutState = {
      order: [...finalists],
      pool: finalists,
      eliminated: [],
      champion: finalists.length === 1 ? finalists[0] : null,
    };
  }

  function renderStageModeBanners() {
    const isMood = wheelMode === 'mood' && Boolean(moodState);
    if (els.moodBanner) {
      els.moodBanner.hidden = !isMood;
    }
    if (els.moodBannerText && isMood) {
      els.moodBannerText.textContent = `AI Mood Reel (${moodState.items.length}): ${moodState.rationale}`;
    }

    const isKnockout = wheelMode === 'knockout';
    if (els.wheelStage?.classList) {
      els.wheelStage.classList.toggle('has-knockout', isKnockout);
    }
    if (els.spinBtnLabel) {
      els.spinBtnLabel.textContent = isKnockout ? 'Scan & Eliminate' : 'Spin Filmstrip';
    }
    if (els.knockoutHud) {
      els.knockoutHud.hidden = !isKnockout;
    }
    if (!isKnockout) {
      wheel.setStageView?.('filmstrip');
      return;
    }

    wheel.setStageView?.('contact', {
      bracket: knockoutState.order.length > 0 ? knockoutState.order : knockoutState.pool,
      eliminatedIds: knockoutState.eliminated.map((item) => item.id),
      championId: knockoutState.champion ? knockoutState.champion.id : null,
    });

    if (els.knockoutStatusText) {
      if (knockoutState.champion) {
        els.knockoutStatusText.textContent = `Champion Crowned: ${knockoutState.champion.title} (${knockoutState.champion.year})`;
      } else if (knockoutState.pool.length > 0) {
        els.knockoutStatusText.textContent = `Knockout · Round ${knockoutState.eliminated.length + 1} · ${knockoutState.pool.length} Remaining`;
      } else {
        els.knockoutStatusText.textContent = 'Knockout · No eligible titles';
      }
    }

    if (els.knockoutPills) {
      els.knockoutPills.innerHTML = '';
      for (const item of knockoutState.pool) {
        const li = document.createElement('li');
        li.className = knockoutState.champion?.id === item.id ? 'knockout-pill is-champion' : 'knockout-pill';
        li.textContent = item.title;
        els.knockoutPills.append(li);
      }
      for (const item of knockoutState.eliminated) {
        const li = document.createElement('li');
        li.className = 'knockout-pill is-eliminated';
        li.textContent = item.title;
        els.knockoutPills.append(li);
      }
    }
  }

  function renderPoolAndWheel(preserveSlices = false, { force = false } = {}) {
    if (!onlineMode) return;
    const eligible = getFilteredEligible();
    if (els.eligibleCount) {
      els.eligibleCount.textContent =
        wheelScope === 'recommended'
          ? `${eligible.length} Recommended Titles`
          : `${eligible.length} Curated Titles`;
    }
    if (els.wheelStageEyebrow) {
      if (wheelMode === 'mood' && moodState) {
        els.wheelStageEyebrow.textContent = 'Gemini AI · Mood Reel';
      } else if (wheelMode === 'knockout') {
        els.wheelStageEyebrow.textContent = 'Darkroom Bracket · Knockout 5';
      } else {
        els.wheelStageEyebrow.textContent =
          wheelScope === 'recommended'
            ? 'Friend Recommendations · Recommended Only'
            : 'Screening Transport';
      }
    }

    const deferSliceRedraw = !force && !preserveSlices && (spinInFlight || wheel.isSpinning());
    if (deferSliceRedraw) {
      pendingFilterRedraw = true;
    }

    if (!preserveSlices && !deferSliceRedraw) {
      if (wheelMode === 'mood' && moodState) {
        const eligibleIds = new Set(eligible.map((item) => item.id));
        wheelSlices = moodState.items.filter((item) => eligibleIds.has(item.id));
      } else if (wheelMode === 'knockout') {
        drawKnockoutBracket(eligible);
        wheelSlices = [...knockoutState.pool];
      } else {
        wheelSlices = wheelMode === 'full' ? [...eligible] : sampleUniform(eligible, 24);
      }
      wheel.setSlices(wheelSlices);
      const active = wheel.getActiveSlice();
      if (els.needleText) els.needleText.textContent = formatReadout(active);
      updateProgramNote(active);
    }

    renderStageModeBanners();

    const knockoutFinished = wheelMode === 'knockout' && knockoutState.pool.length <= 1 && Boolean(knockoutState.champion);
    const hasSpinnablePool =
      wheelMode === 'mood'
        ? wheelSlices.length > 0
        : wheelMode === 'knockout'
          ? knockoutState.pool.length > 0 && !knockoutFinished
          : eligible.length > 0;
    const guestLocked = isRoomGuest();
    const locked = guestLocked || !hasSpinnablePool || spinInFlight || wheel.isSpinning();
    if (els.spinBtn) els.spinBtn.disabled = locked;
    if (els.reshuffleBtn) {
      els.reshuffleBtn.disabled =
        guestLocked ||
        wheelMode === 'full' ||
        wheelMode === 'mood' ||
        wheelMode === 'knockout' ||
        (wheelMode === 'sample' && eligible.length <= 24) ||
        spinInFlight ||
        wheel.isSpinning();
    }

    renderBrowseList(eligible);
    renderSecondaryDossier(eligible.length);
    applyRoomControlLocks();
  }

  function renderAllPrivateViews() {
    renderSessionButton();
    renderQueueList();
    renderArchiveList();
    renderPoolAndWheel(false);
    if (els.sessionModal?.open) {
      renderSessionModalView();
    }
  }

  async function handleRestore(id, rowEl = null) {
    if (spinInFlight || mutationInFlight) return;
    if (apiAvailable && !sessionState.authenticated) return;

    mutationInFlight = true;
    try {
      if (apiAvailable) {
        const data = await apiJson('/api/sessions/restore', {
          method: 'POST',
          body: JSON.stringify({ id }),
        });
        await motion.animateRowLeave(rowEl);
        sessionState.session = data.session;
      } else if (offlinePreviewSession) {
        await motion.animateRowLeave(rowEl);
        offlinePreviewSession.activeQueue = offlinePreviewSession.activeQueue.filter((e) => e.id !== id);
        offlinePreviewSession.archived = offlinePreviewSession.archived.filter((e) => e.id !== id);
      }
      openNoteEditorIds.delete(id);
      noteDraftById.delete(id);
      ratingErrorById.delete(id);
      savingRatingIds.delete(id);
      renderQueueList();
      renderArchiveList();
      renderPoolAndWheel(Boolean(activeRoom));
    } catch (err) {
      if (!err.handledAuth) {
        reportActionError(err.message || 'Unable to restore title.');
      }
    } finally {
      mutationInFlight = false;
      renderSecondaryDossier(getFilteredEligible().length);
    }
  }

  async function handleMarkWatched(id, rowEl = null, ratingOptions = null) {
    if (spinInFlight || mutationInFlight) return;
    if (apiAvailable && !sessionState.authenticated) return;

    mutationInFlight = true;
    try {
      const normalizedRating =
        ratingOptions && Number.isInteger(ratingOptions.rating) && ratingOptions.rating >= 1 && ratingOptions.rating <= 5
          ? ratingOptions.rating
          : null;
      const normalizedNote =
        ratingOptions && typeof ratingOptions.note === 'string'
          ? ratingOptions.note.trim().slice(0, 240)
          : '';

      if (apiAvailable) {
        const body = { id };
        if (normalizedRating !== null) body.rating = normalizedRating;
        if (normalizedNote) body.note = normalizedNote;
        const data = await apiJson('/api/sessions/archive-now', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        await motion.animateRowLeave(rowEl);
        sessionState.session = data.session;
      } else if (offlinePreviewSession) {
        await motion.animateRowLeave(rowEl);
        const existing = offlinePreviewSession.activeQueue.find((e) => e.id === id);
        offlinePreviewSession.activeQueue = offlinePreviewSession.activeQueue.filter((e) => e.id !== id);
        const now = nowServerMs();
        const existingArchivedIdx = offlinePreviewSession.archived.findIndex((e) => e.id === id);
        if (existingArchivedIdx === -1) {
          const newEntry = {
            id,
            selectedAt: existing?.selectedAt ?? now,
            expiredAt: now,
            archivedReason: 'manual',
          };
          if (normalizedRating !== null) newEntry.rating = normalizedRating;
          if (normalizedNote) newEntry.ratingNote = normalizedNote;
          if (normalizedRating !== null || normalizedNote) newEntry.ratedAt = now;
          offlinePreviewSession.archived = [newEntry, ...offlinePreviewSession.archived];
        } else if (normalizedRating !== null || normalizedNote) {
          offlinePreviewSession.archived = offlinePreviewSession.archived.map((entry, idx) => {
            if (idx !== existingArchivedIdx) return entry;
            const { rating: _r, ratingNote: _n, ratedAt: _t, ...base } = entry;
            if (normalizedRating !== null) base.rating = normalizedRating;
            if (normalizedNote) base.ratingNote = normalizedNote;
            base.ratedAt = now;
            return base;
          });
        }
      }
      renderQueueList();
      renderArchiveList();
      renderPoolAndWheel(Boolean(activeRoom));
    } catch (err) {
      if (!err.handledAuth) {
        reportActionError(err.message || 'Unable to mark title watched.');
      }
    } finally {
      mutationInFlight = false;
      renderSecondaryDossier(getFilteredEligible().length);
    }
  }

  async function handleRateEntry(id, { rating = null, note = '' } = {}, options = {}) {
    if (!onlineMode || savingRatingIds.has(id)) return;
    if (apiAvailable && !sessionState.authenticated) return;

    const normalizedRating =
      Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null;
    const normalizedNote = typeof note === 'string' ? note.trim().slice(0, 240) : '';

    savingRatingIds.add(id);
    ratingErrorById.delete(id);
    renderArchiveList();

    let rateSucceeded = false;
    try {
      if (apiAvailable) {
        const data = await apiJson('/api/sessions/rate', {
          method: 'POST',
          body: JSON.stringify({ id, rating: normalizedRating, note: normalizedNote }),
        });
        sessionState.session = data.session;
      } else if (offlinePreviewSession) {
        const now = nowServerMs();
        offlinePreviewSession.archived = offlinePreviewSession.archived.map((entry) => {
          if (entry.id !== id) return entry;
          const { rating: _r, ratingNote: _n, ratedAt: _t, ...base } = entry;
          if (normalizedRating !== null || normalizedNote) {
            if (normalizedRating !== null) base.rating = normalizedRating;
            if (normalizedNote) base.ratingNote = normalizedNote;
            base.ratedAt = now;
          }
          return base;
        });
      }

      rateSucceeded = true;
      if (options.closeNoteEditorOnSuccess) {
        openNoteEditorIds.delete(id);
        noteDraftById.delete(id);
      }
      if (els.sessionModal?.open) {
        renderSessionModalView();
      }
    } catch (err) {
      if (err.handledAuth) return;
      ratingErrorById.set(id, err.message || 'Unable to save rating.');
    } finally {
      savingRatingIds.delete(id);
      if (!apiAvailable || sessionState.authenticated) {
        renderArchiveList();
        renderSecondaryDossier(getFilteredEligible().length);

        const rowEl = els.archiveList?.querySelector(`[data-item-id="${id}"]`);
        if (rowEl) {
          if (rateSucceeded && options.animateStars && normalizedRating !== null) {
            const starWrap = rowEl.querySelector('.star-rating');
            if (starWrap) {
              motion.animateStarSelection(starWrap, normalizedRating);
            }
          }
          if (Number.isInteger(options.focusStarScore)) {
            const activeEl = document.activeElement;
            const canRestoreFocus =
              !activeEl || activeEl === document.body || els.archiveList?.contains(activeEl);
            if (canRestoreFocus) {
              const targetStarBtn = rowEl.querySelector(
                `.star-btn[data-score="${options.focusStarScore}"]`,
              );
              targetStarBtn?.focus({ preventScroll: true });
            }
          }
        }
      }
    }
  }

  async function handleRestoreAllWatched() {
    if (!onlineMode || spinInFlight || mutationInFlight) return;
    const session = getActiveSessionRecord();
    if (!session || session.archived.length === 0) return;

    mutationInFlight = true;
    renderSecondaryDossier(getFilteredEligible().length);
    try {
      if (apiAvailable) {
        const idsToRestore = session.archived.map((e) => e.id);
        for (const id of idsToRestore) {
          const data = await apiJson('/api/sessions/restore', {
            method: 'POST',
            body: JSON.stringify({ id }),
          });
          sessionState.session = data.session;
        }
      } else if (offlinePreviewSession) {
        offlinePreviewSession.archived = [];
      }
      openNoteEditorIds.clear();
      noteDraftById.clear();
      ratingErrorById.clear();
      savingRatingIds.clear();
    } catch (err) {
      if (!err.handledAuth) {
        reportActionError(err.message || 'Unable to restore watched titles.');
      }
    } finally {
      renderArchiveList();
      renderPoolAndWheel(Boolean(activeRoom));
      mutationInFlight = false;
      renderSecondaryDossier(getFilteredEligible().length);
    }
  }

  async function openDialog(dialogEl) {
    if (!dialogEl || dialogEl.open) return;
    dialogEl.showModal();
    motion.animateModalOpen(dialogEl);
  }

  async function closeDialog(dialogEl) {
    if (!dialogEl || !dialogEl.open) return;
    await motion.animateModalClose(dialogEl);
    dialogEl.close();
  }

  function setPasswordVisibility(visible) {
    if (!els.authPassword || !els.togglePasswordBtn) return;
    const isVisible = Boolean(visible);
    els.authPassword.type = isVisible ? 'text' : 'password';
    els.togglePasswordBtn.setAttribute('aria-pressed', String(isVisible));
    els.togglePasswordBtn.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
    const eye = els.togglePasswordBtn.querySelector('.icon-eye');
    const eyeOff = els.togglePasswordBtn.querySelector('.icon-eye-off');
    if (eye) eye.hidden = isVisible;
    if (eyeOff) eyeOff.hidden = !isVisible;
  }

  function renderAuthConfirmBanner() {
    if (!els.authConfirmBanner) return;
    const show = Boolean(pendingEmailConfirmation && authMethod === 'email');
    els.authConfirmBanner.hidden = !show;
    if (show && els.authConfirmBody) {
      els.authConfirmBody.textContent = pendingEmailConfirmation.message;
    }
  }

  function buildCleanOAuthSearch(rawSearch) {
    const params = new URLSearchParams(rawSearch || '');
    for (const key of ['code', 'state', 'error', 'error_code', 'error_description']) {
      params.delete(key);
    }
    return params.toString();
  }

  function updateGoogleOAuthButtonState() {
    if (!els.authGoogleBtn) return;
    els.authGoogleBtn.disabled =
      !apiAvailable || authInFlight || !publicConfig.supabaseConfigured || authMethod !== 'email';
  }

  function startGoogleOAuthLogin() {
    if (authInFlight) return;
    if (!apiAvailable || !publicConfig.supabaseConfigured) {
      showToast('Offline Preview · Start the local server (npm start) for Google Sign In.');
      return;
    }

    authInFlight = true;
    updateGoogleOAuthButtonState();

    try {
      const nextSearch = buildCleanOAuthSearch(global.location?.search || '');
      const originPrefix = global.location?.origin && global.location.origin !== 'null'
        ? global.location.origin
        : '';
      const redirectTarget = `${originPrefix}${global.location?.pathname || '/'}${nextSearch ? `?${nextSearch}` : ''}`;
      const oauthUrl = `/api/supabase-auth/oauth/google?redirectTo=${encodeURIComponent(redirectTarget)}`;
      if (global.location && typeof global.location.assign === 'function') {
        global.location.assign(oauthUrl);
      } else if (global.location) {
        global.location.href = oauthUrl;
      }
    } catch {
      authInFlight = false;
      updateGoogleOAuthButtonState();
      showToast('Could not start Google sign-in. Please try again.');
    }
  }

  function setAuthMethod(nextMethod) {
    const canUseEmail = Boolean(publicConfig.supabaseConfigured);
    authMethod = nextMethod === 'email' && canUseEmail ? 'email' : 'session';
    const isEmail = authMethod === 'email';

    if (els.authMethodTabs) {
      els.authMethodTabs.hidden = !canUseEmail;
    }
    if (els.authOauthPanel) {
      els.authOauthPanel.hidden = !(canUseEmail && isEmail);
    }
    updateGoogleOAuthButtonState();
    els.authMethodEmail?.classList.toggle('is-active', isEmail);
    els.authMethodEmail?.setAttribute('aria-pressed', String(isEmail));
    els.authMethodSession?.classList.toggle('is-active', !isEmail);
    els.authMethodSession?.setAttribute('aria-pressed', String(!isEmail));

    if (els.authEmailField) els.authEmailField.hidden = !isEmail;
    if (els.authSessionIdField) els.authSessionIdField.hidden = isEmail;
    if (els.sessionAuthLead) {
      els.sessionAuthLead.textContent = isEmail
        ? 'Sign in or create an account with your email to store your synced 24-hour watchlist, watched history, ratings, and watch region.'
        : 'Sign in or create a private Session ID with a password to store your isolated 24-hour watchlist, watched history, and ratings.';
    }
    if (els.authTabRegister) {
      els.authTabRegister.textContent = isEmail ? 'Create Account' : 'Create Session';
    }
    if (els.authPassword) {
      els.authPassword.placeholder =
        authMode === 'register' || !isEmail ? 'Minimum 8 characters' : 'Account password';
    }
    if (!isEmail) {
      pendingEmailConfirmation = null;
    }
    renderAuthConfirmBanner();
    setAuthMode(authMode);
  }

  function setAuthMode(nextMode) {
    authMode = nextMode === 'register' ? 'register' : 'login';
    const isRegister = authMode === 'register';
    const isEmail = authMethod === 'email';

    els.authTabLogin?.classList.toggle('is-active', !isRegister);
    els.authTabLogin?.setAttribute('aria-pressed', String(!isRegister));
    els.authTabRegister?.classList.toggle('is-active', isRegister);
    els.authTabRegister?.setAttribute('aria-pressed', String(isRegister));

    if (els.generateSessionIdBtn) {
      els.generateSessionIdBtn.hidden = isEmail || !isRegister || !apiAvailable;
    }
    if (els.authConfirmRow) els.authConfirmRow.hidden = !isRegister;
    if (els.authPassword) {
      els.authPassword.autocomplete = isRegister ? 'new-password' : 'current-password';
      els.authPassword.minLength = isRegister ? 8 : 6;
      els.authPassword.placeholder =
        isRegister || !isEmail ? 'Minimum 8 characters' : 'Account password';
    }
    if (els.authSubmitBtn) {
      if (isEmail) {
        els.authSubmitBtn.textContent = isRegister ? 'Create Email Account' : 'Sign In with Email';
      } else {
        els.authSubmitBtn.textContent = isRegister ? 'Create Private Session' : 'Sign In';
      }
    }
    if (els.sessionFeedback && apiAvailable) {
      els.sessionFeedback.textContent = '';
    }
  }

  function renderSessionModalView() {
    const showActive = apiAvailable && sessionState.authenticated && sessionState.session && !showAuthViewWhileSignedIn;
    const isSupabaseAccount = sessionState.authMode === 'supabase';

    if (els.sessionAuthView) els.sessionAuthView.hidden = showActive;
    if (els.sessionActiveView) els.sessionActiveView.hidden = !showActive;
    updateGoogleOAuthButtonState();

    if (els.sessionModalTitle) {
      if (showActive) {
        els.sessionModalTitle.textContent = isSupabaseAccount ? 'Active Email Account' : 'Active Private Session';
      } else {
        els.sessionModalTitle.textContent = publicConfig.supabaseConfigured
          ? 'Sign In or Create Account'
          : 'Private Screening Session';
      }
    }

    if (showActive && sessionState.session) {
      if (els.activeSessionKicker) {
        els.activeSessionKicker.textContent = isSupabaseAccount
          ? 'Synced Email Account'
          : 'Active Private Session';
      }
      if (els.activeSessionIdLabel) {
        els.activeSessionIdLabel.textContent = isSupabaseAccount
          ? sessionState.supabaseUser?.email || sessionState.session.email || sessionState.session.id
          : sessionState.session.id;
      }
      if (els.activeSessionWatchingCount) {
        els.activeSessionWatchingCount.textContent = String(sessionState.session.activeQueue.length);
      }
      if (els.activeSessionWatchedCount) {
        els.activeSessionWatchedCount.textContent = String(sessionState.session.archived.length);
      }
      renderAvgRatingValue(els.activeSessionAvgRating, sessionState.session);
      if (els.sessionWatchRegion) {
        els.sessionWatchRegion.value = getWatchRegion();
      }
      if (els.sessionUpdateEmailForm) {
        els.sessionUpdateEmailForm.hidden = !isSupabaseAccount;
      }
      if (els.sessionUpdateEmailBtn) {
        els.sessionUpdateEmailBtn.disabled = !apiAvailable || authInFlight || !isSupabaseAccount;
      }
      if (els.sessionUpdateEmailHint) {
        const showHint = Boolean(isSupabaseAccount && pendingEmailChange?.email);
        els.sessionUpdateEmailHint.hidden = !showHint;
        els.sessionUpdateEmailHint.textContent = showHint
          ? pendingEmailChange.message ||
            `Pending confirmation for ${pendingEmailChange.email}. Check your email inbox(es).`
          : '';
      }
      return;
    }

    if (els.sessionUpdateEmailForm) {
      els.sessionUpdateEmailForm.hidden = true;
    }

    setAuthMethod(authMethod);
    if (els.authBackToActiveBtn) {
      els.authBackToActiveBtn.hidden = !(apiAvailable && sessionState.authenticated && showAuthViewWhileSignedIn);
    }
    if (!apiAvailable) {
      if (els.authSubmitBtn) els.authSubmitBtn.disabled = true;
      if (els.generateSessionIdBtn) els.generateSessionIdBtn.disabled = true;
      if (els.sessionFeedback) {
        els.sessionFeedback.textContent = 'Offline Preview · Start the local server (npm start) for Private Sessions.';
      }
    } else {
      if (els.authSubmitBtn) els.authSubmitBtn.disabled = authInFlight;
      if (els.generateSessionIdBtn) els.generateSessionIdBtn.disabled = false;
    }
  }

  function isEmailAuthenticated() {
    return Boolean(apiAvailable && sessionState.authenticated && sessionState.authMode === 'supabase');
  }

  function closeDialogsBeforeAuthModal() {
    [els.moodModal, els.recommendModal, els.roomModal].forEach((dlg) => {
      if (dlg?.open) {
        try {
          dlg.close?.();
        } catch {
          // Ignore dialog close errors in non-DOM test mocks
        }
      }
    });
  }

  function requireEmailAuthForFeature(featureLabel) {
    if (!apiAvailable || isEmailAuthenticated()) return true;
    closeDialogsBeforeAuthModal();
    const promptMsg =
      sessionState.authMode === 'session'
        ? `Sign in with a verified Email account to ${featureLabel} (Session IDs only store watchlists).`
        : `Sign in with a verified Email account to ${featureLabel}.`;
    openSessionModal('login', null, promptMsg, { forceEmailAuth: true });
    showToast(`Email sign-in required to ${featureLabel}.`);
    return false;
  }

  function openSessionModal(defaultTab = 'login', nextPendingPickId = null, initialFeedback = '', options = {}) {
    pendingSaveId = nextPendingPickId || null;
    pendingEmailConfirmation = null;
    showAuthViewWhileSignedIn = Boolean(options?.forceEmailAuth);
    authMode = defaultTab === 'register' ? 'register' : 'login';
    authMethod = publicConfig.supabaseConfigured ? 'email' : 'session';
    if (els.authEmail) els.authEmail.value = '';
    if (els.authSessionId) els.authSessionId.value = '';
    if (els.authPassword) els.authPassword.value = '';
    if (els.authPasswordConfirm) els.authPasswordConfirm.value = '';
    setPasswordVisibility(false);
    renderSessionModalView();
    if (els.sessionFeedback) {
      if (initialFeedback) {
        els.sessionFeedback.textContent = initialFeedback;
      } else if (pendingSaveId && apiAvailable) {
        els.sessionFeedback.textContent = `Sign in or create an account to save title #${pendingSaveId} to Currently Watching.`;
      } else if (apiAvailable) {
        els.sessionFeedback.textContent = '';
      }
    }
    openDialog(els.sessionModal);
  }

  async function hydrateSessionMeAfterAuth() {
    try {
      const meData = await apiJson('/api/sessions/me', { method: 'GET' });
      if (meData?.authenticated) {
        applySessionResponse(meData);
      }
    } catch {
      // Keep provisional sessionState if /api/sessions/me is unavailable
    }
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    if (!apiAvailable || authInFlight) return;

    const isEmail = authMethod === 'email' && publicConfig.supabaseConfigured;
    const password = els.authPassword?.value || '';
    const confirmPassword = els.authPasswordConfirm?.value || '';
    let email = '';
    let sessionId = '';

    pendingEmailConfirmation = null;
    renderAuthConfirmBanner();

    if (isEmail) {
      email = (els.authEmail?.value || '').trim().toLowerCase();
      if (!EMAIL_REGEX.test(email) || email.length > 254) {
        if (els.sessionFeedback) {
          els.sessionFeedback.textContent = 'Enter a valid email address.';
        }
        els.authEmail?.focus();
        return;
      }
      if (authMode === 'register') {
        if (password.trim().length === 0 || password.length < 8 || password.length > 128) {
          if (els.sessionFeedback) {
            els.sessionFeedback.textContent = 'Password must be 8–128 characters and not whitespace only.';
          }
          els.authPassword?.focus();
          return;
        }
        if (password !== confirmPassword) {
          if (els.sessionFeedback) {
            els.sessionFeedback.textContent = 'Passwords do not match.';
          }
          els.authPasswordConfirm?.focus();
          return;
        }
      } else if (password.trim().length === 0 || password.length > 128) {
        if (els.sessionFeedback) {
          els.sessionFeedback.textContent = 'Enter your account password.';
        }
        els.authPassword?.focus();
        return;
      }
    } else {
      sessionId = (els.authSessionId?.value || '').trim().toLowerCase();
      if (!SESSION_ID_REGEX.test(sessionId)) {
        if (els.sessionFeedback) {
          els.sessionFeedback.textContent =
            'Session ID must be 3–32 characters (lowercase letters, numbers, hyphens, or underscores, starting with a letter or number).';
        }
        els.authSessionId?.focus();
        return;
      }

      if (authMode === 'register') {
        if (password.trim().length === 0 || password.length < 8 || password.length > 128) {
          if (els.sessionFeedback) {
            els.sessionFeedback.textContent = 'Password must be 8–128 characters and not whitespace only.';
          }
          els.authPassword?.focus();
          return;
        }
        if (password !== confirmPassword) {
          if (els.sessionFeedback) {
            els.sessionFeedback.textContent = 'Passwords do not match.';
          }
          els.authPasswordConfirm?.focus();
          return;
        }
      } else if (password.trim().length === 0 || password.length > 128) {
        if (els.sessionFeedback) {
          els.sessionFeedback.textContent = 'Enter your session password.';
        }
        els.authPassword?.focus();
        return;
      }
    }

    authInFlight = true;
    if (els.authSubmitBtn) els.authSubmitBtn.disabled = true;
    if (els.sessionFeedback) {
      if (isEmail) {
        els.sessionFeedback.textContent = authMode === 'register' ? 'Creating account…' : 'Signing in…';
      } else {
        els.sessionFeedback.textContent = authMode === 'register' ? 'Creating private session…' : 'Signing in…';
      }
    }

    try {
      let data;
      if (isEmail) {
        const endpoint = authMode === 'register' ? '/api/supabase-auth/signup' : '/api/supabase-auth/login';
        const redirectTo = global.location?.origin
          ? `${global.location.origin}${global.location.pathname || '/'}`
          : '';
        data = await apiJson(endpoint, {
          method: 'POST',
          body: JSON.stringify(
            authMode === 'register'
              ? { email, password, redirectTo }
              : { email, password },
          ),
        });

        if (
          data?.status === 'confirmation_required' ||
          data?.pendingEmailConfirmation ||
          !data?.authenticated
        ) {
          const confirmMsg =
            data?.message || 'Check your email to confirm your account, then sign in.';
          pendingEmailConfirmation = {
            email: data?.email || email,
            message: confirmMsg,
          };
          if (els.authPassword) els.authPassword.value = '';
          if (els.authPasswordConfirm) els.authPasswordConfirm.value = '';
          setPasswordVisibility(false);
          renderAuthConfirmBanner();
          if (els.sessionFeedback) els.sessionFeedback.textContent = confirmMsg;
          return;
        }

        applySessionResponse(data);
        await hydrateSessionMeAfterAuth();
        await refreshCatalogAndRecommendations({ preserveSlices: Boolean(activeRoom) }).catch(() => {});
      } else {
        const endpoint = authMode === 'register' ? '/api/sessions/register' : '/api/sessions/login';
        data = await apiJson(endpoint, {
          method: 'POST',
          body: JSON.stringify({ sessionId, password }),
        });
        applySessionResponse(data);
      }

      guestExcludedIds.clear();
      showAuthViewWhileSignedIn = false;
      pendingEmailConfirmation = null;
      if (els.authEmail) els.authEmail.value = '';
      if (els.authSessionId) els.authSessionId.value = '';
      if (els.authPassword) els.authPassword.value = '';
      if (els.authPasswordConfirm) els.authPasswordConfirm.value = '';
      setPasswordVisibility(false);

      const pickToSave = pendingSaveId;
      pendingSaveId = null;
      let pickSaved = false;

      if (pickToSave) {
        try {
          const selectData = await apiJson('/api/sessions/select', {
            method: 'POST',
            body: JSON.stringify({ id: pickToSave }),
          });
          sessionState.session = selectData.session;
          pickSaved = true;
        } catch (selectErr) {
          if (selectErr.handledAuth) return;
          renderSessionButton();
          renderQueueList();
          renderArchiveList();
          renderPoolAndWheel(Boolean(activeRoom));
          renderSessionModalView();
          motion.animateLedgerUnlock(els.panelQueue);
          motion.animateLedgerUnlock(els.panelArchive);
          if (els.sessionFeedback) {
            els.sessionFeedback.textContent = selectErr.message || 'Signed in, but could not save pick.';
          }
          return;
        }
      }

      renderSessionButton();
      renderQueueList();
      renderArchiveList();
      renderPoolAndWheel(Boolean(activeRoom));
      await closeDialog(els.sessionModal);

      if (pickSaved) {
        els.tabQueue?.click?.();
        showToast('Saved pick to My Watching (24h)!');
      } else {
        motion.animateLedgerUnlock(els.panelQueue);
      }
      motion.animateLedgerUnlock(els.panelArchive);
      if (pickSaved) {
        const savedRow = els.queueList?.querySelector(`[data-item-id="${pickToSave}"]`);
        if (savedRow) motion.animateRowEnter(savedRow);
      }
    } catch (err) {
      if (els.sessionFeedback) {
        els.sessionFeedback.textContent = err.message || 'Authentication failed.';
      }
    } finally {
      authInFlight = false;
      if (els.authSubmitBtn) els.authSubmitBtn.disabled = !apiAvailable;
    }
  }

  async function handleUpdateEmailSubmit(e) {
    e.preventDefault();
    if (!apiAvailable || authInFlight || !isEmailAuthenticated()) return;
    const nextEmail = (els.sessionUpdateEmailInput?.value || '').trim().toLowerCase();
    if (!nextEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      if (els.sessionFeedback) els.sessionFeedback.textContent = 'Enter a valid new email address.';
      els.sessionUpdateEmailInput?.focus();
      return;
    }

    const currentEmail = String(
      sessionState.supabaseUser?.email || sessionState.session?.email || '',
    )
      .trim()
      .toLowerCase();
    if (currentEmail && nextEmail === currentEmail) {
      if (els.sessionFeedback) {
        els.sessionFeedback.textContent = 'New email must be different from your current email.';
      }
      els.sessionUpdateEmailInput?.focus();
      return;
    }

    const redirectTo = global.location?.origin
      ? `${global.location.origin}${global.location.pathname || '/'}`
      : '';

    authInFlight = true;
    if (els.sessionUpdateEmailBtn) els.sessionUpdateEmailBtn.disabled = true;
    if (els.sessionFeedback) els.sessionFeedback.textContent = '';

    try {
      const data = await apiJson('/api/supabase-auth/update-email', {
        method: 'POST',
        body: JSON.stringify({ email: nextEmail, redirectTo }),
      });

      if (data?.status === 'confirmation_required' || data?.pendingEmailConfirmation) {
        const msg =
          data?.message ||
          `Confirmation sent to ${data?.pendingEmail || nextEmail}. Check your email inbox(es) to finish updating.`;
        pendingEmailChange = {
          email: data?.pendingEmail || nextEmail,
          message: msg,
        };
        if (els.sessionUpdateEmailInput) els.sessionUpdateEmailInput.value = '';
        renderSessionModalView();
        if (els.sessionFeedback) els.sessionFeedback.textContent = msg;
        showToast(msg);
        return;
      }

      pendingEmailChange = null;
      applySessionResponse(data);
      if (els.sessionUpdateEmailInput) els.sessionUpdateEmailInput.value = '';
      renderSessionButton();
      renderSessionModalView();
      const updatedMsg = data?.message || `Account email updated to ${data?.email || nextEmail}.`;
      if (els.sessionFeedback) els.sessionFeedback.textContent = updatedMsg;
      showToast(updatedMsg);
    } catch (err) {
      if (err?.handledAuth) return;
      if (els.sessionFeedback) {
        els.sessionFeedback.textContent = err?.message || 'Unable to update email.';
      }
    } finally {
      authInFlight = false;
      if (els.sessionUpdateEmailBtn) {
        els.sessionUpdateEmailBtn.disabled = !apiAvailable || !isEmailAuthenticated();
      }
    }
  }

  async function handleLogout() {
    if (!apiAvailable || authInFlight) return;
    authInFlight = true;
    if (els.sessionLogoutBtn) els.sessionLogoutBtn.disabled = true;
    const endpoint =
      sessionState.authMode === 'supabase' ? '/api/supabase-auth/logout' : '/api/sessions/logout';
    try {
      await apiJson(endpoint, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } catch {
      // Clear client private state even if request fails
    } finally {
      authInFlight = false;
      if (els.sessionLogoutBtn) els.sessionLogoutBtn.disabled = false;
      clearPrivateViewState();
      await closeDialog(els.sessionModal);
      renderPoolAndWheel(Boolean(activeRoom));
      await refreshCatalogAndRecommendations({ preserveSlices: true }).catch(() => {});
      motion.animateLedgerUnlock(els.panelQueue);
      motion.animateLedgerUnlock(els.panelArchive);
    }
  }

  function openWatchModal(item) {
    if (!item || !els.watchModal) return;
    currentWatchModalItem = item;
    const typeLabel = (TYPE_LABELS[item.type] || item.type || 'Title').toUpperCase();
    const tierLabel = item.tier === 'underrated' ? 'Underrated Gem' : 'Essential Pick';
    if (els.watchModalKicker) {
      els.watchModalKicker.textContent = `${typeLabel} · ${item.year}`;
    }
    if (els.watchModalTitle) {
      els.watchModalTitle.textContent = `${item.title} (${item.year})`;
    }
    if (els.watchModalMeta) {
      els.watchModalMeta.textContent = [`#${item.id}`, tierLabel, item.subcategory, item.language]
        .filter(Boolean)
        .join(' · ');
    }
    syncRegionSelects(getWatchRegion());
    applyMediaElements(
      {
        containerEl: els.watchModalMediaRow,
        posterEl: els.watchModalPosterImg,
        runtimeEl: els.watchModalRuntimePill,
        trailerEl: els.watchModalTrailerLink,
      },
      mediaByItemId.get(item.id) || null,
      item.title,
    );
    openDialog(els.watchModal);
    loadAndRenderWatchPanel(item, els.watchModalBody, 'modal');
  }

  function showWinnerModal(selected, entry, { isKnockoutChampion = false } = {}) {
    if (!els.winnerModal || !selected) return;
    currentWinnerId = selected.id;
    winnerDraftRating = null;
    if (els.winnerRatingNote) els.winnerRatingNote.value = '';
    const inWatchRoom = Boolean(activeRoom);
    const isRoomGuestViewer = Boolean(activeRoom && !activeRoom.isHost);
    const isGuestHttp = apiAvailable && !sessionState.authenticated;
    const session = getActiveSessionRecord();
    const alreadyArchived = Boolean(session?.archived?.some((e) => e.id === selected.id));

    if (els.winnerKicker) {
      const prefix = isKnockoutChampion ? 'KNOCKOUT CHAMPION · ' : '';
      if (inWatchRoom) {
        els.winnerKicker.textContent = `${prefix}WATCH ROOM ${activeRoom.code} · ${selected.id}`;
      } else if (isGuestHttp) {
        els.winnerKicker.textContent = `${prefix}GUEST SCREENING · ${selected.id} · UNLISTED`;
      } else if (!apiAvailable) {
        els.winnerKicker.textContent = `${prefix}OFFLINE PREVIEW · ${selected.id}`;
      } else {
        const acctPrefix = sessionState.authMode === 'supabase' ? 'ACCOUNT' : 'SESSION';
        els.winnerKicker.textContent = `${prefix}SELECTED SCREENING · ${selected.id} · ${acctPrefix}: ${String(session.id || '').toUpperCase()}`;
      }
    }

    applyMediaElements(
      {
        containerEl: els.winnerMediaCard,
        posterEl: els.winnerPosterImg,
        runtimeEl: els.winnerRuntimePill,
        trailerEl: els.winnerTrailerLink,
      },
      mediaByItemId.get(selected.id) || null,
      selected.title,
    );

    if (els.winnerModalTitle) {
      els.winnerModalTitle.textContent = `${selected.title} (${selected.year})`;
    }

    if (els.winnerBadges) {
      els.winnerBadges.innerHTML = '';
      const badgeItems = [
        { text: TYPE_LABELS[selected.type] || selected.type, cls: '' },
        {
          text: selected.tier === 'underrated' ? 'Underrated Gem' : 'Essential Pick',
          cls: selected.tier === 'underrated' ? 'tier-underrated' : 'tier-essential',
        },
        { text: selected.subcategory, cls: '' },
        { text: selected.language, cls: '' },
      ];
      if (selected.recommendedBy) {
        badgeItems.push({ text: `Rec. by ${selected.recommendedBy}`, cls: 'tier-essential' });
      }
      for (const b of badgeItems) {
        const span = document.createElement('span');
        span.className = `winner-badge ${b.cls}`.trim();
        span.textContent = b.text;
        els.winnerBadges.append(span);
      }
    }

    if (els.winnerSynopsis) {
      els.winnerSynopsis.textContent = selected.synopsis || '';
    }

    if (isGuestHttp) {
      els.winnerCountdownBox?.classList.add('is-guest');
      if (els.winnerCountdownLabel) {
        els.winnerCountdownLabel.textContent = inWatchRoom
          ? 'WATCH ROOM PICK · SIGN IN TO SAVE TO YOUR WATCHLIST'
          : 'GUEST SPIN · NOT SAVED TO A PRIVATE SESSION';
      }
      if (els.winnerTimerReadout) els.winnerTimerReadout.hidden = true;
      if (els.winnerTrack) els.winnerTrack.hidden = true;
      if (els.winnerKeepBtn) els.winnerKeepBtn.hidden = true;
      if (els.winnerSigninBtn) {
        els.winnerSigninBtn.hidden = false;
        els.winnerSigninBtn.textContent = 'Sign In to Save Pick';
      }
      if (els.winnerWatchedBtn) els.winnerWatchedBtn.hidden = true;
      if (els.winnerRestoreBtn) els.winnerRestoreBtn.hidden = true;
    } else {
      els.winnerCountdownBox?.classList.remove('is-guest');
      if (els.winnerCountdownLabel) {
        els.winnerCountdownLabel.textContent = inWatchRoom
          ? 'SAVE TO YOUR PERSONAL 24-HOUR WATCHLIST'
          : '24-HOUR SCREENING HOLD · AUTO-ARCHIVES ON EXPIRY';
      }
      if (els.winnerTimerReadout) els.winnerTimerReadout.hidden = false;
      if (els.winnerTrack) els.winnerTrack.hidden = false;
      const now = nowServerMs();
      const remaining = Math.max(0, (entry?.expiresAt ?? now + DAY_MS) - now);
      if (els.winnerTimerReadout) {
        els.winnerTimerReadout.textContent = formatDuration(remaining);
      }
      if (els.winnerProgressFill) {
        els.winnerProgressFill.style.transform = `scaleX(${Math.max(0, Math.min(1, remaining / DAY_MS)).toFixed(4)})`;
      }
      if (els.winnerKeepBtn) {
        els.winnerKeepBtn.hidden = false;
        els.winnerKeepBtn.textContent = inWatchRoom
          ? 'Save to My Watching (24h)'
          : 'Keep Currently Watching (24h)';
      }
      if (els.winnerSigninBtn) els.winnerSigninBtn.hidden = true;
      if (els.winnerWatchedBtn) els.winnerWatchedBtn.hidden = false;
      if (els.winnerRestoreBtn) els.winnerRestoreBtn.hidden = isRoomGuestViewer;
    }

    if (els.winnerRatingBox) {
      const showWinnerRating = !isGuestHttp && Boolean(session) && !alreadyArchived;
      els.winnerRatingBox.hidden = !showWinnerRating;
      if (els.winnerRatingStars) {
        els.winnerRatingStars.innerHTML = '';
        if (showWinnerRating) {
          els.winnerRatingStars.append(
            createStarRatingControl({
              currentRating: winnerDraftRating,
              label: `Rate ${selected.title}`,
              compact: false,
              disabled: false,
              onRate: (nextScore) => {
                winnerDraftRating = nextScore;
              },
            }),
          );
        }
      }
    }

    syncRegionSelects(getWatchRegion());
    openDialog(els.winnerModal);
    loadAndRenderWatchPanel(selected, els.winnerWatchContent, 'winner');
  }

  function isRoomGuest() {
    return Boolean(activeRoom && !activeRoom.isHost);
  }

  function getPersonalQueueEntry(itemId) {
    const session = getActiveSessionRecord();
    if (!session || !Array.isArray(session.activeQueue)) return null;
    return session.activeQueue.find((e) => e.id === itemId) || null;
  }

  function extractRoomCodeFromInput(rawInput) {
    if (typeof rawInput !== 'string') return '';
    const trimmed = rawInput.trim();
    if (!trimmed) return '';
    let candidate = trimmed;
    if (trimmed.includes('://') || trimmed.includes('?') || /room=/i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed, global.location?.origin || 'http://127.0.0.1');
        const paramCode = parsed.searchParams.get('room');
        if (paramCode) candidate = paramCode;
      } catch {
        const match = trimmed.match(/[?&]room=([a-z0-9-]+)/i);
        if (match) candidate = match[1];
      }
    }
    const normalized = candidate.trim().toUpperCase().replace(/-/g, '');
    return ROOM_CODE_REGEX.test(normalized) ? normalized : '';
  }

  function buildRoomUrl(code) {
    const origin = global.location?.origin || '';
    const pathname = global.location?.pathname || '/';
    return `${origin}${pathname}?room=${encodeURIComponent(code)}`;
  }

  function getKnockoutSettlementKey(ko) {
    if (!ko || typeof ko !== 'object') return 'none';
    const elimIds = Array.isArray(ko.eliminatedIds)
      ? ko.eliminatedIds.join(',')
      : Array.isArray(ko.eliminated)
        ? ko.eliminated.map((x) => x.id).join(',')
        : '';
    return [
      ko.status || '',
      ko.round ?? '',
      ko.championId || ko.champion?.id || '',
      ko.lastEliminated?.id || '',
      elimIds,
      ko.updatedAt ?? '',
    ].join('|');
  }

  function buildRoomFiltersPayload() {
    return {
      pool: 'all',
      types: [...activeFilters.types],
      tiers: [...activeFilters.tiers],
      subcategory: activeFilters.subcategory || 'all',
      decade: activeFilters.decade || 'all',
      language: activeFilters.language || 'all',
      search: activeFilters.search || '',
      recommendedOnly: wheelScope === 'recommended',
      wheelScope,
      wheelMode,
      mood: moodState?.mood || null,
    };
  }

  function applyRoomFiltersToLocalState(roomFilters) {
    if (!roomFilters || typeof roomFilters !== 'object') return;
    if (Array.isArray(roomFilters.types) && roomFilters.types.length > 0) {
      activeFilters.types = roomFilters.types.filter((t) => ALL_TYPES.includes(t));
    } else if (roomFilters.pool === 'movie') {
      activeFilters.types = ['movie', 'anime_movie'];
    } else if (roomFilters.pool === 'series') {
      activeFilters.types = ['tv', 'anime_series'];
    } else {
      activeFilters.types = [...ALL_TYPES];
    }

    if (Array.isArray(roomFilters.tiers)) {
      activeFilters.tiers = roomFilters.tiers.filter((t) => ALL_TIERS.includes(t));
    }
    if (typeof roomFilters.subcategory === 'string') {
      activeFilters.subcategory = roomFilters.subcategory || 'all';
      if (els.filterSubcategory) els.filterSubcategory.value = activeFilters.subcategory;
      syncSubcategoryTriggerLabel();
    }
    if (typeof roomFilters.decade === 'string') {
      activeFilters.decade = roomFilters.decade || 'all';
    }
    if (typeof roomFilters.language === 'string') {
      activeFilters.language = roomFilters.language || 'all';
    }
    if (typeof roomFilters.search === 'string') {
      activeFilters.search = roomFilters.search;
      if (els.filterSearch) els.filterSearch.value = roomFilters.search;
      syncSearchClearButton();
    }

    wheelScope =
      roomFilters.recommendedOnly === true || roomFilters.wheelScope === 'recommended'
        ? 'recommended'
        : 'all';
    if (
      typeof roomFilters.wheelMode === 'string' &&
      ['sample', 'full', 'knockout'].includes(roomFilters.wheelMode)
    ) {
      wheelMode = roomFilters.wheelMode;
    }

    renderPoolFilterButtons();
    renderRecommendedNavControls();
  }

  function applyRoomControlLocks() {
    const guestLocked = isRoomGuest();
    const controls = [
      els.modeSampleBtn,
      els.modeFullBtn,
      els.modeKnockoutBtn,
      els.moodBuilderBtn,
      els.moodExitBtn,
      els.knockoutResetBtn,
      els.resetFiltersBtn,
      els.subcategoryTriggerBtn,
      els.filterSubcategory,
      els.filterSearch,
      els.searchClearBtn,
      els.poolAllBtn,
    ];
    for (const el of controls) {
      if (el) el.disabled = guestLocked;
    }

    for (const btn of els.filterPools?.querySelectorAll('button[data-type]') || []) {
      btn.disabled = guestLocked;
    }
    for (const btn of els.filterTiers?.querySelectorAll('button[data-tier]') || []) {
      btn.disabled = guestLocked;
    }
    for (const btn of els.filterDecade?.querySelectorAll('button[data-decade]') || []) {
      btn.disabled = guestLocked;
    }
    for (const btn of els.filterLanguage?.querySelectorAll('button[data-language]') || []) {
      btn.disabled = guestLocked;
    }
    if (guestLocked) {
      if (els.spinBtn) els.spinBtn.disabled = true;
      if (els.reshuffleBtn) els.reshuffleBtn.disabled = true;
      if (els.recommendedModeBtn) els.recommendedModeBtn.disabled = true;
      for (const cardBtn of els.mediumIndexGrid?.querySelectorAll('button[data-jump-type]') || []) {
        cardBtn.disabled = true;
      }
    }
  }

  function renderPresenceList(listEl, members) {
    if (!listEl) return;
    listEl.innerHTML = '';
    for (const member of members) {
      const li = document.createElement('li');
      li.className = member.isHost ? 'room-presence-chip is-host' : 'room-presence-chip';
      li.textContent = member.isHost ? `${member.name} (Host)` : member.name;
      listEl.append(li);
    }
  }

  function renderRoomUi() {
    const inRoom = Boolean(activeRoom);
    const members =
      roomPresence.members.length > 0
        ? roomPresence.members
        : inRoom
          ? [
              {
                key: 'self',
                name: activeRoom.isHost
                  ? activeRoom.hostName || 'Host'
                  : roomDisplayName || 'Guest',
                isHost: Boolean(activeRoom.isHost),
              },
            ]
          : [];
    const viewerCount = inRoom ? Math.max(1, roomPresence.count || members.length || 1) : 0;

    if (els.roomNavBtn) {
      els.roomNavBtn.classList?.toggle('is-live', inRoom);
    }
    if (els.roomNavDot) els.roomNavDot.hidden = !inRoom;
    if (els.roomNavLabel) {
      els.roomNavLabel.textContent = inRoom ? `Room · ${activeRoom.code}` : 'Watch Room';
    }
    if (els.roomNavBadge) {
      els.roomNavBadge.hidden = !inRoom;
      els.roomNavBadge.textContent = String(viewerCount);
    }

    if (els.liveRoomBar) {
      els.liveRoomBar.hidden = !inRoom;
    }

    if (inRoom) {
      if (els.roomRoleBadge) {
        els.roomRoleBadge.textContent = activeRoom.isHost
          ? 'Host Controlling'
          : 'Guest View · Host Controls';
        els.roomRoleBadge.classList?.toggle('is-guest', !activeRoom.isHost);
      }
      if (els.roomCodeBadge) {
        els.roomCodeBadge.textContent = `LIVE · ${activeRoom.code}`;
      }
      if (els.roomConnBadge) {
        const isLive = roomStatus === 'connected' || roomStatus === 'polling';
        els.roomConnBadge.classList?.toggle('is-connected', isLive);
        if (roomStatus === 'connected') els.roomConnBadge.textContent = 'Live';
        else if (roomStatus === 'polling') els.roomConnBadge.textContent = 'Live Poll';
        else if (roomStatus === 'reconnecting') els.roomConnBadge.textContent = 'Reconnecting…';
        else if (roomStatus === 'error' || roomStatus === 'unavailable') {
          els.roomConnBadge.textContent = 'Offline Sync';
        } else {
          els.roomConnBadge.textContent = 'Connecting…';
        }
      }
      if (els.roomViewersPill) {
        els.roomViewersPill.textContent = `${viewerCount} watching`;
      }
      renderPresenceList(els.roomPresenceChips, members);
      if (els.roomLeaveBtn) {
        els.roomLeaveBtn.textContent = activeRoom.isHost ? 'End Room' : 'Leave Room';
      }
    }

    if (els.roomLobbyView) els.roomLobbyView.hidden = inRoom;
    if (els.roomActiveView) els.roomActiveView.hidden = !inRoom;

    if (inRoom) {
      if (els.roomActiveRoleKicker) {
        els.roomActiveRoleKicker.textContent = activeRoom.isHost
          ? 'Hosting Live Watch Room'
          : `Watching ${activeRoom.hostName || 'Host'}'s Room`;
      }
      if (els.roomActiveCodeLabel) els.roomActiveCodeLabel.textContent = activeRoom.code;
      if (els.roomInviteUrlLabel) els.roomInviteUrlLabel.textContent = buildRoomUrl(activeRoom.code);
      if (els.roomActiveViewersCount) els.roomActiveViewersCount.textContent = String(viewerCount);
      renderPresenceList(els.roomModalMembersList, members);
      if (els.roomModalLeaveBtn) {
        els.roomModalLeaveBtn.textContent = activeRoom.isHost
          ? 'End Room for Everyone'
          : 'Leave Watch Room';
      }
    } else {
      setRoomModalTab(roomModalTab);
    }
  }

  function setRoomModalTab(nextTab) {
    roomModalTab = nextTab === 'join' ? 'join' : 'create';
    const isJoin = roomModalTab === 'join';
    els.roomTabCreate?.classList.toggle('is-active', !isJoin);
    els.roomTabCreate?.setAttribute('aria-pressed', String(!isJoin));
    els.roomTabJoin?.classList.toggle('is-active', isJoin);
    els.roomTabJoin?.setAttribute('aria-pressed', String(isJoin));
    if (els.roomCreatePanel) els.roomCreatePanel.hidden = isJoin;
    if (els.roomJoinPanel) els.roomJoinPanel.hidden = !isJoin;
  }

  function openRoomModal(defaultTab = 'create') {
    if (!els.roomModal) return;
    if (!activeRoom) {
      roomModalTab = defaultTab === 'join' ? 'join' : 'create';
    }
    if (els.roomFeedback) {
      els.roomFeedback.textContent = apiAvailable
        ? ''
        : 'Offline Preview · Start the local server (npm start) to use Live Watch Rooms.';
    }
    if (els.roomCreateSubmitBtn) els.roomCreateSubmitBtn.disabled = !apiAvailable || roomInFlight;
    if (els.roomJoinSubmitBtn) els.roomJoinSubmitBtn.disabled = !apiAvailable || roomInFlight;
    renderRoomUi();
    openDialog(els.roomModal);
  }

  async function copyRoomInviteLink(feedbackEl = null) {
    if (!activeRoom) return;
    const inviteUrl = buildRoomUrl(activeRoom.code);
    try {
      if (global.navigator?.clipboard?.writeText) {
        await global.navigator.clipboard.writeText(inviteUrl);
        if (feedbackEl) feedbackEl.textContent = `Copied invite link: ${inviteUrl}`;
        showToast('Copied Watch Room invite link!');
        return;
      }
    } catch {
      // Fallback below
    }
    if (feedbackEl) feedbackEl.textContent = `Share link: ${inviteUrl}`;
    showToast(`Watch Room link: ${inviteUrl}`);
  }

  function teardownRoomRealtime() {
    if (roomBroadcastDeferredTimer !== null) {
      clearTimeout(roomBroadcastDeferredTimer);
      roomBroadcastDeferredTimer = null;
    }
    if (roomRealtimeClient) {
      try {
        roomRealtimeClient.close();
      } catch {
        // Ignore teardown errors
      }
      roomRealtimeClient = null;
    }
    if (roomPollTimer !== null) {
      if (typeof clearInterval === 'function') {
        clearInterval(roomPollTimer);
      }
      roomPollTimer = null;
    }
    if (roomFilterSyncTimer !== null) {
      clearTimeout(roomFilterSyncTimer);
      roomFilterSyncTimer = null;
    }
    roomStatus = 'idle';
    roomPresence = { count: 0, members: [] };
  }

  function shouldReplayActiveSpin(room) {
    const spin = room?.activeSpin;
    if (!spin || !spin.selected) return false;
    const ko = room?.knockout;
    if (!ko) return true;
    const koTs = Number.isFinite(ko.roundStartedAt)
      ? ko.roundStartedAt
      : Number.isFinite(ko.updatedAt)
        ? ko.updatedAt
        : 0;
    const spinTs = Number.isFinite(spin.startedAt) ? spin.startedAt : 0;
    return spinTs > koTs;
  }

  function flushPendingFilterRedraw(defaultPreserveSlices = true) {
    const applyQueued = pendingFilterRedraw;
    pendingFilterRedraw = false;
    renderPoolAndWheel(applyQueued ? false : defaultPreserveSlices);
  }

  function resetActiveRoomState() {
    roomSessionEpoch += 1;
    teardownRoomRealtime();
    activeRoom = null;
    hostSpinPending = false;
    hostKnockoutPending = false;
    roomLastSettledSpinId = null;
    roomActiveAnimatingSpinId = null;
    roomLastKnockoutKey = null;
    roomActiveAnimatingKnockoutKey = null;
    roomCancelledSpinIds.clear();
    roomReconcileQueued = false;
    roomBroadcastTimestamps.length = 0;
    pendingBroadcastAnimate = false;
    spinInFlight = false;
    pendingFilterRedraw = false;
  }

  function cacheRoomItems(itemsList) {
    if (!Array.isArray(itemsList)) return;
    for (const item of itemsList) {
      if (item && typeof item.id === 'string' && !catalogById.has(item.id)) {
        catalogById.set(item.id, item);
      }
    }
  }

  async function settleRoomSpin(spin, { animate = true } = {}) {
    if (!activeRoom || !spin || !spin.selected) return;
    const targetRoomCode = activeRoom.code;
    const startEpoch = roomSessionEpoch;
    const spinKey = spin.spinId || `${spin.id}:${spin.startedAt || ''}`;
    if (
      spinKey &&
      (spinKey === roomLastSettledSpinId ||
        spinKey === roomActiveAnimatingSpinId ||
        roomCancelledSpinIds.has(spinKey))
    ) {
      return;
    }
    roomActiveAnimatingSpinId = spinKey;
    cacheRoomItems([spin.selected]);

    if (spin.filters) {
      applyRoomFiltersToLocalState(spin.filters);
    }
    if (wheelMode === 'knockout') {
      wheelMode = 'sample';
    }

    if (Array.isArray(spin.sliceIds) && spin.sliceIds.length > 0) {
      const rebuilt = spin.sliceIds.map((id) => catalogById.get(id)).filter(Boolean);
      if (!rebuilt.some((item) => item.id === spin.selected.id)) {
        rebuilt.push(spin.selected);
      }
      const sameSlices =
        wheelSlices.length === rebuilt.length &&
        wheelSlices.every((item, idx) => item.id === rebuilt[idx].id);
      if (!sameSlices) {
        wheelSlices = rebuilt;
        wheel.setSlices(wheelSlices);
      }
    } else if (
      wheelSlices.length === 0 ||
      !wheelSlices.some((slice) => slice.id === spin.selected.id)
    ) {
      const eligible = getFilteredEligible();
      const basePool = wheelMode === 'full' ? [...eligible] : sampleUniform(eligible, 24);
      if (!basePool.some((item) => item.id === spin.selected.id)) {
        const insertAt =
          Number.isInteger(spin.winnerIndex) && spin.winnerIndex >= 0
            ? Math.min(spin.winnerIndex, basePool.length)
            : 0;
        basePool.splice(insertAt, 0, spin.selected);
      }
      wheelSlices = basePool;
      wheel.setSlices(wheelSlices);
    }

    let winnerIndex = wheelSlices.findIndex((slice) => slice.id === spin.selected.id);
    if (winnerIndex === -1) {
      winnerIndex = Number.isInteger(spin.winnerIndex) && spin.winnerIndex >= 0
        ? Math.min(spin.winnerIndex, wheelSlices.length)
        : 0;
      wheelSlices.splice(winnerIndex, 0, spin.selected);
      wheel.setSlices(wheelSlices);
    }

    let cancelled = false;
    spinInFlight = true;
    try {
      if (animate) {
        sound.unlock();
        els.needleReadout?.classList.remove('locked-in');
        motion.animateSpinStart(els.wheelShell, null, els.spinBtn);
        const spinResult = await wheel.spinToIndex(winnerIndex);
        if (spinResult?.cancelled && spinKey) {
          roomCancelledSpinIds.add(spinKey);
        }
        if (
          spinResult?.cancelled ||
          !activeRoom ||
          activeRoom.code !== targetRoomCode ||
          roomSessionEpoch !== startEpoch
        ) {
          cancelled = true;
          return;
        }
        sound.playWin();
      }
      if (!activeRoom || activeRoom.code !== targetRoomCode || roomSessionEpoch !== startEpoch) {
        cancelled = true;
        return;
      }
      if (els.needleText) els.needleText.textContent = formatReadout(spin.selected);
      els.needleReadout?.classList.add('locked-in');
      updateProgramNote(spin.selected);
      motion.animateWinnerLock(els.needleReadout, document.getElementById('program-note'));
      roomLastSettledSpinId = spinKey;
    } finally {
      roomActiveAnimatingSpinId = null;
      spinInFlight = false;
      if (activeRoom?.code === targetRoomCode && roomSessionEpoch === startEpoch) {
        flushPendingFilterRedraw(true);
        applyRoomControlLocks();
      }
    }

    if (cancelled || !activeRoom || activeRoom.code !== targetRoomCode || roomSessionEpoch !== startEpoch) {
      return;
    }
    showWinnerModal(spin.selected, getPersonalQueueEntry(spin.selected.id));
  }

  async function applyRoomKnockoutUpdate(ko, { action = 'round', animate = true } = {}) {
    if (!activeRoom) return;
    const targetRoomCode = activeRoom.code;
    const startEpoch = roomSessionEpoch;
    const koKey = getKnockoutSettlementKey(ko);
    if (koKey === roomLastKnockoutKey || koKey === roomActiveAnimatingKnockoutKey) {
      return;
    }

    if (!ko) {
      knockoutState = { order: [], pool: [], eliminated: [], champion: null };
      roomLastKnockoutKey = koKey;
      if (wheelMode === 'knockout') {
        wheelMode = preMoodWheelMode || 'sample';
      }
      renderPoolAndWheel(false);
      applyRoomControlLocks();
      return;
    }

    cacheRoomItems([...(ko.order || []), ...(ko.pool || []), ...(ko.eliminated || []), ko.champion]);
    wheelMode = 'knockout';
    roomActiveAnimatingKnockoutKey = koKey;
    let cancelled = false;

    try {
      if (animate && action === 'round' && ko.lastEliminated) {
        const prePool =
          wheelSlices.length > 1 && wheelSlices.some((s) => s.id === ko.lastEliminated.id)
            ? [...wheelSlices]
            : [...(ko.pool || []), ko.lastEliminated];
        const elimIdx = Math.max(
          0,
          prePool.findIndex((item) => item.id === ko.lastEliminated.id),
        );
        wheelSlices = prePool;
        wheel.setSlices(wheelSlices);
        wheel.setStageView?.('contact', {
          bracket: Array.isArray(ko.order) && ko.order.length > 0 ? ko.order : prePool,
          eliminatedIds: (ko.eliminated || [])
            .filter((item) => item.id !== ko.lastEliminated.id)
            .map((item) => item.id),
          championId: null,
        });
        spinInFlight = true;
        sound.unlock();
        els.needleReadout?.classList.remove('locked-in');
        motion.animateSpinStart(els.wheelShell, null, els.spinBtn);
        const spinResult = await wheel.spinToIndex(elimIdx);
        if (
          spinResult?.cancelled ||
          !activeRoom ||
          activeRoom.code !== targetRoomCode ||
          roomSessionEpoch !== startEpoch
        ) {
          cancelled = true;
          return;
        }
        sound.playWin();
      }

      if (!activeRoom || activeRoom.code !== targetRoomCode || roomSessionEpoch !== startEpoch) {
        cancelled = true;
        return;
      }

      knockoutState = {
        order: Array.isArray(ko.order) ? ko.order : [],
        pool: Array.isArray(ko.pool) ? ko.pool : [],
        eliminated: Array.isArray(ko.eliminated) ? ko.eliminated : [],
        champion: ko.champion || null,
      };
      wheelSlices = [...knockoutState.pool];
      wheel.setSlices(wheelSlices);
      roomLastKnockoutKey = koKey;
    } finally {
      roomActiveAnimatingKnockoutKey = null;
      spinInFlight = false;
      if (activeRoom?.code === targetRoomCode && roomSessionEpoch === startEpoch) {
        flushPendingFilterRedraw(true);
        applyRoomControlLocks();
      }
    }

    if (cancelled || !activeRoom || activeRoom.code !== targetRoomCode || roomSessionEpoch !== startEpoch) {
      return;
    }

    if (knockoutState.champion) {
      if (els.needleText) els.needleText.textContent = formatReadout(knockoutState.champion);
      els.needleReadout?.classList.add('locked-in');
      updateProgramNote(knockoutState.champion);
      motion.animateWinnerLock(els.needleReadout, document.getElementById('program-note'));
      if (action !== 'start') {
        showWinnerModal(
          knockoutState.champion,
          getPersonalQueueEntry(knockoutState.champion.id),
          { isKnockoutChampion: true },
        );
      }
    } else if (ko.lastEliminated) {
      if (els.needleText) {
        els.needleText.textContent = `Eliminated: ${ko.lastEliminated.title} (${knockoutState.pool.length} left)`;
      }
      showToast(`Eliminated ${ko.lastEliminated.title} · ${knockoutState.pool.length} left`);
    }
  }

  async function runSingleRoomReconcile(code) {
    if (!apiAvailable || !activeRoom || activeRoom.code !== code) return;
    const startEpoch = roomSessionEpoch;
    try {
      const data = await apiJson(`/api/rooms/${encodeURIComponent(code)}`, { method: 'GET' });
      if (!data?.room || !activeRoom || activeRoom.code !== code || roomSessionEpoch !== startEpoch) return;
      const animateKo = pendingBroadcastAnimate;
      pendingBroadcastAnimate = false;

      const prevFiltersJson = JSON.stringify(activeRoom.filters || {});
      const prevKoKey = roomLastKnockoutKey;
      activeRoom = { ...data.room, isHost: Boolean(data.room.isHost) };
      if (!activeRoom.isHost && JSON.stringify(activeRoom.filters || {}) !== prevFiltersJson) {
        applyRoomFiltersToLocalState(activeRoom.filters);
        renderPoolAndWheel(false);
        applyRoomControlLocks();
      }
      if (!activeRoom.knockout && prevKoKey && prevKoKey !== 'none' && !spinInFlight && !wheel.isSpinning()) {
        await applyRoomKnockoutUpdate(null, { action: 'reset', animate: false });
      }
      const nextSpin = activeRoom.activeSpin;
      const nextSpinKey = nextSpin ? (nextSpin.spinId || `${nextSpin.id}:${nextSpin.startedAt || ''}`) : '';
      const spinNeedsReplay =
        shouldReplayActiveSpin(activeRoom) &&
        Boolean(nextSpinKey) &&
        nextSpinKey !== roomLastSettledSpinId &&
        nextSpinKey !== roomActiveAnimatingSpinId &&
        !roomCancelledSpinIds.has(nextSpinKey);
      if (spinNeedsReplay) {
        void settleRoomSpin(activeRoom.activeSpin, { animate: true });
      } else if (!spinInFlight && !wheel.isSpinning() && activeRoom.knockout) {
        const nextKoKey = getKnockoutSettlementKey(activeRoom.knockout);
        if (nextKoKey !== prevKoKey) {
          const inferredAction = animateKo
            ? (activeRoom.knockout.lastEliminated ? 'round' : 'start')
            : 'sync';
          void applyRoomKnockoutUpdate(activeRoom.knockout, {
            action: inferredAction,
            animate: animateKo && inferredAction !== 'start' && inferredAction !== 'sync',
          });
        }
      }
      if (activeRoom?.code === code && roomSessionEpoch === startEpoch) {
        renderRoomUi();
      }
    } catch (err) {
      if (err?.status === 404 && activeRoom?.code === code && roomSessionEpoch === startEpoch) {
        resetActiveRoomState();
        applyRoomControlLocks();
        renderRecommendedNavControls();
        renderMediumBreakdown();
        renderRoomUi();
        renderPoolAndWheel(false, { force: true });
        showToast('Watch Room ended or expired.');
      }
    }
  }

  function reconcileRoomStateFromServer(code, { animateKnockout = false } = {}) {
    if (!apiAvailable || !activeRoom || activeRoom.code !== code) return Promise.resolve();
    if (animateKnockout) pendingBroadcastAnimate = true;

    if (roomReconcilePromise) {
      roomReconcileQueued = true;
      return roomReconcilePromise;
    }

    const startEpoch = roomSessionEpoch;
    roomReconcilePromise = (async () => {
      do {
        roomReconcileQueued = false;
        await runSingleRoomReconcile(code);
      } while (
        roomReconcileQueued &&
        activeRoom &&
        activeRoom.code === code &&
        roomSessionEpoch === startEpoch
      );
    })().finally(() => {
      roomReconcilePromise = null;
      roomReconcileQueued = false;
    });

    return roomReconcilePromise;
  }

  function scheduleBroadcastReconcile(code, { animateKnockout = false } = {}) {
    if (!apiAvailable || !activeRoom || activeRoom.code !== code) return;
    if (animateKnockout) pendingBroadcastAnimate = true;
    const now = Date.now();
    while (roomBroadcastTimestamps.length > 0 && now - roomBroadcastTimestamps[0] > 2000) {
      roomBroadcastTimestamps.shift();
    }
    if (roomBroadcastTimestamps.length < 6) {
      roomBroadcastTimestamps.push(now);
      reconcileRoomStateFromServer(code, { animateKnockout });
      return;
    }
    if (roomBroadcastDeferredTimer === null) {
      const startEpoch = roomSessionEpoch;
      roomBroadcastDeferredTimer = setTimeout(() => {
        roomBroadcastDeferredTimer = null;
        if (activeRoom?.code === code && roomSessionEpoch === startEpoch) {
          roomBroadcastTimestamps.push(Date.now());
          reconcileRoomStateFromServer(code);
        }
      }, 450);
    }
  }

  function handleRoomBroadcast(eventName, payload) {
    if (!activeRoom) return;
    if (payload?.code && payload.code !== activeRoom.code) return;

    if (eventName === 'room_closed') {
      scheduleBroadcastReconcile(activeRoom.code);
      return;
    }

    if (eventName === 'filters_updated') {
      if (activeRoom.isHost) return;
      scheduleBroadcastReconcile(activeRoom.code);
      return;
    }

    if (eventName === 'spin_started') {
      if (hostSpinPending) return;
      scheduleBroadcastReconcile(activeRoom.code);
      return;
    }

    if (eventName === 'knockout_updated') {
      if (hostKnockoutPending || (activeRoom.isHost && payload?.action !== 'sync')) return;
      scheduleBroadcastReconcile(activeRoom.code, { animateKnockout: true });
    }
  }

  function connectRoomRealtime(room) {
    teardownRoomRealtime();
    if (!room) return;

    if (
      publicConfig.supabaseConfigured &&
      publicConfig.realtimeWsUrl &&
      publicConfig.supabasePublishableKey &&
      global.CR?.realtime?.createRoomRealtimeClient
    ) {
      if (!roomUserKey) {
        roomUserKey = `viewer-${cryptoRandomInt(1000000).toString(36)}-${Date.now().toString(36)}`;
      }
      const fallbackName = room.isHost
        ? room.hostName || 'Host'
        : roomDisplayName || 'Guest';
      let hasJoinedOnce = false;
      roomRealtimeClient = global.CR.realtime.createRoomRealtimeClient({
        wsUrl: publicConfig.realtimeWsUrl,
        apiKey: publicConfig.supabasePublishableKey,
        topic: room.topic,
        userKey: roomUserKey,
        meta: {
          name: fallbackName,
          isHost: Boolean(room.isHost),
          role: room.isHost ? 'host' : 'guest',
        },
        onBroadcast: handleRoomBroadcast,
        onPresence: (presence) => {
          roomPresence = presence || { count: 0, members: [] };
          renderRoomUi();
        },
        onStatusChange: (nextStatus) => {
          roomStatus = nextStatus;
          if (nextStatus === 'connected') {
            if (hasJoinedOnce) {
              reconcileRoomStateFromServer(room.code);
            } else {
              hasJoinedOnce = true;
            }
          }
          renderRoomUi();
        },
      });
    } else {
      roomStatus = 'polling';
      roomPollTimer = setInterval(() => {
        if (activeRoom?.code) {
          reconcileRoomStateFromServer(activeRoom.code);
        }
      }, 2000);
      renderRoomUi();
    }
  }

  async function createRoom(hostName = '') {
    if (!apiAvailable || roomInFlight) return null;
    if (!requireEmailAuthForFeature('create a Watch Room')) return null;
    roomInFlight = true;
    if (els.roomCreateSubmitBtn) els.roomCreateSubmitBtn.disabled = true;
    try {
      const cleanHostName = String(hostName || '').trim().slice(0, 24);
      if (cleanHostName) roomDisplayName = cleanHostName;
      const data = await apiJson('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({
          ...(cleanHostName ? { hostName: cleanHostName } : {}),
          filters: buildRoomFiltersPayload(),
        }),
      });
      roomSessionEpoch += 1;
      activeRoom = data.room;
      roomLastSettledSpinId = activeRoom.activeSpin?.spinId || null;
      roomLastKnockoutKey = getKnockoutSettlementKey(activeRoom.knockout);
      if (wheelMode === 'knockout' && knockoutState.order.length > 0) {
        try {
          const koRes = await apiJson(`/api/rooms/${encodeURIComponent(activeRoom.code)}/knockout`, {
            method: 'POST',
            body: JSON.stringify({
              action: 'start',
              contestantIds: knockoutState.order.map((item) => item.id),
              filters: buildRoomFiltersPayload(),
            }),
          });
          if (koRes?.room) activeRoom = koRes.room;
          if (koRes?.knockout) {
            knockoutState = {
              order: Array.isArray(koRes.knockout.order) ? koRes.knockout.order : [],
              pool: Array.isArray(koRes.knockout.pool) ? koRes.knockout.pool : [],
              eliminated: Array.isArray(koRes.knockout.eliminated) ? koRes.knockout.eliminated : [],
              champion: koRes.knockout.champion || null,
            };
            wheelSlices = [...knockoutState.pool];
            wheel.setSlices(wheelSlices);
            roomLastKnockoutKey = getKnockoutSettlementKey(koRes.knockout);
          }
        } catch {
          // Room created cleanly; initial bracket sync best-effort
        }
      }
      connectRoomRealtime(activeRoom);
      applyRoomControlLocks();
      renderRecommendedNavControls();
      renderMediumBreakdown();
      renderPoolAndWheel(true);
      renderRoomUi();
      showToast(`Watch Room ${activeRoom.code} created!`);
      return activeRoom;
    } catch (err) {
      if (els.roomFeedback) els.roomFeedback.textContent = err.message || 'Unable to create Watch Room.';
      showToast(err.message || 'Unable to create Watch Room.');
      return null;
    } finally {
      roomInFlight = false;
      if (els.roomCreateSubmitBtn) els.roomCreateSubmitBtn.disabled = !apiAvailable;
    }
  }

  async function joinRoom(rawCodeOrLink, guestName = '', { silentMissing = false } = {}) {
    if (!apiAvailable || roomInFlight) return null;
    const code = extractRoomCodeFromInput(rawCodeOrLink);
    if (!code) {
      const msg = 'Enter a valid 6-character Watch Room code or invite link.';
      if (els.roomFeedback) els.roomFeedback.textContent = msg;
      if (!silentMissing) showToast(msg);
      return null;
    }
    roomInFlight = true;
    if (els.roomJoinSubmitBtn) els.roomJoinSubmitBtn.disabled = true;
    try {
      const cleanGuestName = String(guestName || '').trim().slice(0, 24);
      if (cleanGuestName) roomDisplayName = cleanGuestName;
      const data = await apiJson(`/api/rooms/${encodeURIComponent(code)}`, { method: 'GET' });
      if (!data?.room) {
        throw new Error('Watch room not found or expired.');
      }
      roomSessionEpoch += 1;
      activeRoom = data.room;
      roomLastSettledSpinId = null;
      roomLastKnockoutKey = null;
      applyRoomFiltersToLocalState(activeRoom.filters);
      renderPoolAndWheel(false);
      connectRoomRealtime(activeRoom);
      applyRoomControlLocks();
      renderRecommendedNavControls();
      renderMediumBreakdown();
      renderRoomUi();
      if (shouldReplayActiveSpin(activeRoom)) {
        await settleRoomSpin(activeRoom.activeSpin, { animate: true });
      }
      if (activeRoom?.code === code && activeRoom.knockout) {
        await applyRoomKnockoutUpdate(activeRoom.knockout, { action: 'sync', animate: false });
      }
      showToast(
        activeRoom.isHost
          ? `Rejoined Watch Room ${activeRoom.code} as Host.`
          : `Joined Watch Room ${activeRoom.code}!`,
      );
      return activeRoom;
    } catch (err) {
      const msg = err.message || 'Watch room not found or expired.';
      if (els.roomFeedback) els.roomFeedback.textContent = msg;
      showToast(msg);
      return null;
    } finally {
      roomInFlight = false;
      if (els.roomJoinSubmitBtn) els.roomJoinSubmitBtn.disabled = !apiAvailable;
    }
  }

  async function leaveOrCloseRoom() {
    if (!activeRoom) return;
    const wasHost = Boolean(activeRoom.isHost);
    const code = activeRoom.code;
    resetActiveRoomState();
    applyRoomControlLocks();
    renderRecommendedNavControls();
    renderMediumBreakdown();
    renderRoomUi();
    renderPoolAndWheel(false, { force: true });
    if (els.roomModal?.open) {
      await closeDialog(els.roomModal);
    }
    if (wasHost && apiAvailable) {
      try {
        await apiJson(`/api/rooms/${encodeURIComponent(code)}`, { method: 'DELETE' });
      } catch {
        // Ignore close cleanup errors
      }
    }
    showToast(wasHost ? `Ended Watch Room ${code}.` : `Left Watch Room ${code}.`);
  }

  async function syncRoomFiltersNow({ knockoutAction = null } = {}) {
    if (!apiAvailable || !activeRoom?.isHost) return;
    const targetCode = activeRoom.code;
    const startEpoch = roomSessionEpoch;
    try {
      if (knockoutAction === 'reset' && activeRoom.knockout) {
        await syncHostRoomKnockoutAction('reset');
        if (!activeRoom || activeRoom.code !== targetCode || roomSessionEpoch !== startEpoch) return;
      }

      const data = await apiJson(`/api/rooms/${encodeURIComponent(targetCode)}/filters`, {
        method: 'PATCH',
        body: JSON.stringify({ filters: buildRoomFiltersPayload() }),
      });
      if (!activeRoom || activeRoom.code !== targetCode || roomSessionEpoch !== startEpoch) return;
      if (data?.room) {
        activeRoom = data.room;
      }

      if (knockoutAction === 'start' || (knockoutAction === null && wheelMode === 'knockout')) {
        if (knockoutState.order.length > 0) {
          await syncHostRoomKnockoutAction('start', knockoutState.order.map((item) => item.id));
        } else if (activeRoom.knockout) {
          await syncHostRoomKnockoutAction('reset');
        }
      }
    } catch (err) {
      showToast(err.message || 'Unable to sync Watch Room filters.');
    }
  }

  function scheduleHostRoomFilterSync(immediate = false, options = {}) {
    if (!apiAvailable || !activeRoom?.isHost) return;
    if (roomFilterSyncTimer !== null) {
      clearTimeout(roomFilterSyncTimer);
      roomFilterSyncTimer = null;
    }
    if (immediate) {
      syncRoomFiltersNow(options);
      return;
    }
    roomFilterSyncTimer = setTimeout(() => {
      roomFilterSyncTimer = null;
      syncRoomFiltersNow(options);
    }, 220);
  }

  async function syncHostRoomKnockoutAction(action, contestantIds = null) {
    if (!apiAvailable || !activeRoom?.isHost) return null;
    const targetCode = activeRoom.code;
    const startEpoch = roomSessionEpoch;
    hostKnockoutPending = true;
    try {
      const payload = { action };
      if (action === 'start') {
        payload.filters = buildRoomFiltersPayload();
        if (Array.isArray(contestantIds) && contestantIds.length > 0) {
          payload.contestantIds = contestantIds;
        }
      }
      const data = await apiJson(`/api/rooms/${encodeURIComponent(targetCode)}/knockout`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!activeRoom || activeRoom.code !== targetCode || roomSessionEpoch !== startEpoch) {
        return null;
      }
      if (data?.room) {
        activeRoom = data.room;
      }
      if (data?.knockout !== undefined) {
        await applyRoomKnockoutUpdate(data.knockout, {
          action: action === 'round' ? 'round' : action === 'reset' ? 'reset' : 'start',
          animate: action === 'round',
        });
      }
      return data;
    } catch (err) {
      showToast(err.message || 'Unable to sync Knockout bracket.');
      return null;
    } finally {
      hostKnockoutPending = false;
    }
  }

  async function runSyncedRoomSpin() {
    if (!apiAvailable || !activeRoom?.isHost) return;
    const targetCode = activeRoom.code;
    const startEpoch = roomSessionEpoch;
    const spinFilters = buildRoomFiltersPayload();
    const useSliceIds =
      (wheelMode === 'sample' || wheelMode === 'mood') && wheelSlices.length > 0;
    hostSpinPending = true;
    try {
      const data = await apiJson(`/api/rooms/${encodeURIComponent(targetCode)}/spin`, {
        method: 'POST',
        body: JSON.stringify({
          filters: spinFilters,
          ...(useSliceIds ? { sliceIds: wheelSlices.map((s) => s.id) } : {}),
          excludeIds: [],
        }),
      });
      if (!activeRoom || activeRoom.code !== targetCode || roomSessionEpoch !== startEpoch) {
        return;
      }
      if (data?.room) {
        activeRoom = data.room;
      }
      if (data?.spin) {
        await settleRoomSpin(data.spin, { animate: true });
      }
    } finally {
      hostSpinPending = false;
    }
  }

  async function recordPickedSelection(picked) {
    let queueEntry = null;
    if (apiAvailable) {
      if (sessionState.authenticated) {
        const data = await apiJson('/api/sessions/select', {
          method: 'POST',
          body: JSON.stringify({ id: picked.id }),
        });
        sessionState.session = data.session;
        queueEntry = sessionState.session.activeQueue.find((e) => e.id === picked.id) || null;
      } else {
        guestExcludedIds.add(picked.id);
      }
    } else if (offlinePreviewSession) {
      const now = nowServerMs();
      queueEntry = offlinePreviewSession.activeQueue.find((e) => e.id === picked.id);
      if (!queueEntry) {
        queueEntry = { id: picked.id, selectedAt: now, expiresAt: now + DAY_MS };
        offlinePreviewSession.activeQueue.unshift(queueEntry);
      }
    }
    return queueEntry;
  }

  async function handleKnockoutSpin() {
    if (activeRoom?.isHost) {
      const ko = activeRoom.knockout;
      if (!ko || ko.status !== 'active') {
        const started = await syncHostRoomKnockoutAction(
          'start',
          knockoutState.order.map((item) => item.id),
        );
        if (!started?.knockout) return;
        if (started.knockout.champion) {
          showWinnerModal(
            started.knockout.champion,
            getPersonalQueueEntry(started.knockout.champion.id),
            { isKnockoutChampion: true },
          );
          return;
        }
      }
      await syncHostRoomKnockoutAction('round');
      return;
    }

    if (knockoutState.pool.length === 0 || knockoutState.champion) return;

    if (knockoutState.pool.length === 1) {
      const solo = knockoutState.pool[0];
      knockoutState.champion = solo;
      const queueEntry = await recordPickedSelection(solo);
      renderStageModeBanners();
      if (getActiveSessionRecord()) renderQueueList();
      showWinnerModal(solo, queueEntry, { isKnockoutChampion: true });
      return;
    }

    const elimIdx = cryptoRandomInt(knockoutState.pool.length);
    const eliminatedItem = knockoutState.pool[elimIdx];
    const spinResult = await wheel.spinToIndex(elimIdx);
    if (spinResult?.cancelled) return;
    sound.playWin();

    knockoutState.eliminated.push(eliminatedItem);
    knockoutState.pool = knockoutState.pool.filter((_, i) => i !== elimIdx);

    if (knockoutState.pool.length > 1) {
      wheelSlices = [...knockoutState.pool];
      wheel.setSlices(wheelSlices);
      renderStageModeBanners();
      if (els.needleText) {
        els.needleText.textContent = `Eliminated: ${eliminatedItem.title} (${knockoutState.pool.length} left)`;
      }
      showToast(`Eliminated ${eliminatedItem.title} · ${knockoutState.pool.length} contenders left`);
      return;
    }

    const champion = knockoutState.pool[0];
    knockoutState.champion = champion;
    wheelSlices = [champion];
    wheel.setSlices(wheelSlices);
    renderStageModeBanners();
    if (els.needleText) els.needleText.textContent = formatReadout(champion);
    els.needleReadout?.classList.add('locked-in');
    updateProgramNote(champion);
    motion.animateWinnerLock(els.needleReadout, document.getElementById('program-note'));

    const queueEntry = await recordPickedSelection(champion);
    if (onlineMode && getActiveSessionRecord()) {
      renderQueueList();
    }
    showWinnerModal(champion, queueEntry, { isKnockoutChampion: true });
  }

  async function handleSpin() {
    if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
    if (wheelMode === 'knockout') {
      if (knockoutState.pool.length === 0 || knockoutState.champion) return;
      spinInFlight = true;
      sound.unlock();
      els.needleReadout?.classList.remove('locked-in');
      motion.animateSpinStart(els.wheelShell, null, els.spinBtn);
      try {
        await handleKnockoutSpin();
      } catch (err) {
        showToast(err.message || 'Unable to run knockout spin.');
      } finally {
        spinInFlight = false;
        if (onlineMode) flushPendingFilterRedraw(true);
      }
      return;
    }

    if (activeRoom?.isHost) {
      spinInFlight = true;
      sound.unlock();
      els.needleReadout?.classList.remove('locked-in');
      motion.animateSpinStart(els.wheelShell, null, els.spinBtn);
      try {
        await runSyncedRoomSpin();
      } catch (err) {
        showToast(err.message || 'Unable to spin Watch Room.');
      } finally {
        spinInFlight = false;
        if (onlineMode) flushPendingFilterRedraw(true);
      }
      return;
    }

    const poolSource = wheelMode === 'mood' ? wheelSlices : onlineMode ? getFilteredEligible() : wheelSlices;
    if (poolSource.length === 0) return;

    spinInFlight = true;
    sound.unlock();
    els.needleReadout?.classList.remove('locked-in');
    motion.animateSpinStart(els.wheelShell, null, els.spinBtn);

    try {
      let selected = null;
      let queueEntry = null;

      if (wheelMode === 'mood' && moodState) {
        const eligibleIds = new Set(getFilteredEligible().map((item) => item.id));
        const activeMood = moodState.items.filter((item) => eligibleIds.has(item.id));
        if (activeMood.length !== wheelSlices.length) {
          wheelSlices = activeMood;
          wheel.setSlices(wheelSlices);
        }
        if (wheelSlices.length === 0) return;
        const pickIdx = cryptoRandomInt(wheelSlices.length);
        selected = wheelSlices[pickIdx];
        queueEntry = await recordPickedSelection(selected);
        if (moodState) {
          moodState.items = moodState.items.filter((item) => item.id !== selected.id);
        }
      } else {
        const spinFilters = {
          ...activeFilters,
          mode: wheelScope === 'recommended' ? 'recommended' : 'all',
        };

        if (apiAvailable) {
          if (sessionState.authenticated) {
            const data = await apiJson('/api/sessions/spin', {
              method: 'POST',
              body: JSON.stringify({ filters: spinFilters }),
            });
            selected = data.selected;
            sessionState.session = data.session;
            queueEntry = sessionState.session.activeQueue.find((e) => e.id === selected.id) || null;
          } else {
            const data = await apiJson('/api/spin', {
              method: 'POST',
              body: JSON.stringify({
                stateless: true,
                filters: spinFilters,
                excludeIds: Array.from(guestExcludedIds),
              }),
            });
            selected = data.selected;
            guestExcludedIds.add(selected.id);
          }
        } else {
          selected = poolSource[cryptoRandomInt(poolSource.length)];
          if (offlinePreviewSession) {
            const now = nowServerMs();
            queueEntry = offlinePreviewSession.activeQueue.find((e) => e.id === selected.id);
            if (!queueEntry) {
              queueEntry = { id: selected.id, selectedAt: now, expiresAt: now + DAY_MS };
              offlinePreviewSession.activeQueue.unshift(queueEntry);
            }
          }
        }
      }

      if (!selected) return;

      let winnerIndex = wheelSlices.findIndex((s) => s.id === selected.id);
      if (winnerIndex === -1) {
        if (wheelSlices.length === 0) {
          wheelSlices = [selected];
          winnerIndex = 0;
        } else {
          winnerIndex = cryptoRandomInt(wheelSlices.length);
          wheelSlices[winnerIndex] = selected;
        }
        wheel.setSlices(wheelSlices);
      }

      const spinResult = await wheel.spinToIndex(winnerIndex);
      if (spinResult?.cancelled) return;
      sound.playWin();
      if (els.needleText) els.needleText.textContent = formatReadout(selected);
      els.needleReadout?.classList.add('locked-in');
      updateProgramNote(selected);
      motion.animateWinnerLock(els.needleReadout, document.getElementById('program-note'));

      if (onlineMode) {
        if (getActiveSessionRecord()) {
          renderQueueList();
          const newRow = els.queueList?.querySelector(`[data-item-id="${selected.id}"]`);
          if (newRow) motion.animateRowEnter(newRow);
        }
        renderPoolAndWheel(true);
      }
      showWinnerModal(selected, queueEntry);
    } catch (err) {
      if (!err.handledAuth && els.sessionFeedback && els.sessionModal?.open) {
        els.sessionFeedback.textContent = err.message || 'Unable to spin wheel.';
      }
    } finally {
      spinInFlight = false;
      if (onlineMode) flushPendingFilterRedraw(true);
    }
  }

  function setupTabs() {
    const tabs = [
      { btn: els.tabQueue, panel: els.panelQueue },
      { btn: els.tabArchive, panel: els.panelArchive },
      { btn: els.tabBrowse, panel: els.panelBrowse },
    ].filter((t) => t.btn && t.panel);

    const updateTabIndicator = (activeIndex) => {
      if (!els.ledgerTabIndicator) return;
      els.ledgerTabIndicator.style.transform = `translateX(${activeIndex * 100}%)`;
    };

    const initialIdx = Math.max(0, tabs.findIndex((t) => t.btn.classList.contains('active')));
    updateTabIndicator(initialIdx);

    tabs.forEach(({ btn, panel }, idx) => {
      btn.addEventListener('click', () => {
        if (btn.classList.contains('active')) return;
        tabs.forEach((t) => {
          const isTarget = t.btn === btn;
          t.btn.classList.toggle('active', isTarget);
          t.btn.setAttribute('aria-selected', String(isTarget));
          t.panel.classList.toggle('active', isTarget);
          t.panel.dataset.inactive = String(!isTarget);
          t.panel.setAttribute('aria-hidden', String(!isTarget));
          t.panel.inert = !isTarget;
        });
        updateTabIndicator(idx);
        motion.animateTabSwitch(panel);
      });
    });
  }

  function setupEventListeners() {
    els.filterPools?.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (isRoomGuest() || !btn || spinInFlight || wheel.isSpinning()) return;
      if (btn.dataset.pool === 'all') {
        const allActive = ALL_TYPES.every((t) => activeFilters.types.includes(t));
        activeFilters.types = allActive ? [] : [...ALL_TYPES];
      } else if (btn.dataset.type) {
        const t = btn.dataset.type;
        activeFilters.types = activeFilters.types.includes(t)
          ? activeFilters.types.filter((x) => x !== t)
          : [...activeFilters.types, t];
      }
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      motion.animateFilterChange(els.wheelShell);
      scheduleHostRoomFilterSync(true);
    });

    els.filterTiers?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-tier]');
      if (isRoomGuest() || !btn || spinInFlight || wheel.isSpinning()) return;
      const tier = btn.dataset.tier;
      activeFilters.tiers = activeFilters.tiers.includes(tier)
        ? activeFilters.tiers.filter((x) => x !== tier)
        : [...activeFilters.tiers, tier];
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      motion.animateFilterChange(els.wheelShell);
      scheduleHostRoomFilterSync(true);
    });

    els.filterDecade?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-decade]');
      if (isRoomGuest() || !btn || spinInFlight || wheel.isSpinning()) return;
      const next = btn.dataset.decade || 'all';
      activeFilters.decade = activeFilters.decade === next && next !== 'all' ? 'all' : next;
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      motion.animateFilterChange(els.wheelShell);
      scheduleHostRoomFilterSync(true);
    });

    els.filterLanguage?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-language]');
      if (isRoomGuest() || !btn || spinInFlight || wheel.isSpinning()) return;
      const next = btn.dataset.language || 'all';
      activeFilters.language = activeFilters.language === next && next !== 'all' ? 'all' : next;
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      motion.animateFilterChange(els.wheelShell);
      scheduleHostRoomFilterSync(true);
    });

    els.filterSearch?.addEventListener('input', () => {
      if (isRoomGuest()) return;
      activeFilters.search = els.filterSearch.value;
      syncSearchClearButton();
      renderPoolAndWheel(false);
      scheduleHostRoomFilterSync(false);
    });

    els.searchClearBtn?.addEventListener('click', () => {
      if (isRoomGuest()) return;
      if (els.filterSearch) {
        els.filterSearch.value = '';
        els.filterSearch.focus();
      }
      activeFilters.search = '';
      syncSearchClearButton();
      renderPoolAndWheel(false);
      scheduleHostRoomFilterSync(true);
    });

    els.themeToggleBtn?.addEventListener('click', () => {
      const nextTheme = prefs.theme === 'dark' ? 'light' : 'dark';
      applyTheme(nextTheme, { persist: true, refreshCanvas: true });
    });

    els.filterSubcategory?.addEventListener('change', () => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
      activeFilters.subcategory = els.filterSubcategory.value || 'all';
      syncSubcategoryTriggerLabel();
      renderPoolAndWheel(false);
      scheduleHostRoomFilterSync(true);
    });

    els.subcategoryTriggerBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isRoomGuest()) return;
      if (els.subcategoryPopover?.hidden) {
        openSubcategoryPopover();
      } else {
        closeSubcategoryPopover();
      }
    });

    els.subcategoryFilterInput?.addEventListener('input', () => {
      renderSubcategoryMenu(els.subcategoryFilterInput.value);
    });

    document.addEventListener('click', (e) => {
      if (els.subcategoryPopover && !els.subcategoryPopover.hidden && !els.subcategoryPicker?.contains(e.target)) {
        closeSubcategoryPopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && els.subcategoryPopover && !els.subcategoryPopover.hidden) {
        closeSubcategoryPopover();
        els.subcategoryTriggerBtn?.focus();
      }
    });

    const setWheelMode = (nextMode) => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
      if (wheelMode === nextMode && nextMode !== 'knockout') return;
      const wasKnockout = wheelMode === 'knockout';
      moodState = null;
      wheelMode = nextMode;
      if (nextMode === 'sample' || nextMode === 'full') {
        preMoodWheelMode = nextMode;
      }
      renderPoolAndWheel(false);
      wheel.nudgeSettle();
      if (activeRoom?.isHost) {
        if (nextMode === 'knockout') {
          scheduleHostRoomFilterSync(true, { knockoutAction: 'start' });
        } else if (wasKnockout && activeRoom.knockout) {
          scheduleHostRoomFilterSync(true, { knockoutAction: 'reset' });
        } else {
          scheduleHostRoomFilterSync(true, { knockoutAction: 'none' });
        }
      }
    };
    els.modeSampleBtn?.addEventListener('click', () => setWheelMode('sample'));
    els.modeFullBtn?.addEventListener('click', () => setWheelMode('full'));
    els.modeKnockoutBtn?.addEventListener('click', () => setWheelMode('knockout'));
    els.knockoutResetBtn?.addEventListener('click', () => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
      renderPoolAndWheel(false);
      wheel.nudgeSettle();
      if (activeRoom?.isHost) {
        syncHostRoomKnockoutAction('start', knockoutState.order.map((item) => item.id));
      }
    });
    els.moodBuilderBtn?.addEventListener('click', () => {
      if (isRoomGuest()) return;
      openMoodModal();
    });
    els.moodModalCloseBtn?.addEventListener('click', () => closeDialog(els.moodModal));
    els.moodPresets?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mood-preset]');
      if (!btn || !els.moodPromptInput) return;
      els.moodPromptInput.value = btn.dataset.moodPreset || '';
      els.moodPromptInput.focus();
    });
    els.moodForm?.addEventListener('submit', handleMoodBuildSubmit);
    els.moodExitBtn?.addEventListener('click', () => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
      moodState = null;
      wheelMode = preMoodWheelMode || 'sample';
      renderPoolAndWheel(false);
      wheel.nudgeSettle();
      scheduleHostRoomFilterSync(true);
    });

    els.resetFiltersBtn?.addEventListener('click', () => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning()) return;
      if (wheelMode === 'mood') {
        moodState = null;
        wheelMode = preMoodWheelMode || 'sample';
      }
      activeFilters = {
        types: [...ALL_TYPES],
        tiers: [...ALL_TIERS],
        subcategory: 'all',
        decade: 'all',
        language: 'all',
        search: '',
      };
      if (els.filterSearch) els.filterSearch.value = '';
      if (els.filterSubcategory) els.filterSubcategory.value = 'all';
      syncSubcategoryTriggerLabel();
      syncSearchClearButton();
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      scheduleHostRoomFilterSync(true);
    });

    els.mediumIndexGrid?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-jump-type]');
      if (isRoomGuest() || !card || spinInFlight || wheel.isSpinning()) return;
      if (wheelMode === 'mood') {
        moodState = null;
        wheelMode = preMoodWheelMode || 'sample';
      }
      wheelScope = 'all';
      renderRecommendedNavControls();
      activeFilters.types = [card.dataset.jumpType];
      activeFilters.subcategory = 'all';
      if (els.filterSubcategory) els.filterSubcategory.value = 'all';
      syncSubcategoryTriggerLabel();
      renderPoolFilterButtons();
      renderPoolAndWheel(false);
      scheduleHostRoomFilterSync(true);
      document.getElementById('broadsheet-hero')?.scrollIntoView({ behavior: 'smooth' });
    });

    els.restoreAllWatchedBtn?.addEventListener('click', handleRestoreAllWatched);

    els.sessionBtn?.addEventListener('click', () => openSessionModal('login'));
    els.openSessionDrawerBtn?.addEventListener('click', () => openSessionModal('login'));
    els.sessionCloseBtn?.addEventListener('click', () => closeDialog(els.sessionModal));

    els.authMethodEmail?.addEventListener('click', () => setAuthMethod('email'));
    els.authMethodSession?.addEventListener('click', () => setAuthMethod('session'));
    els.authGoogleBtn?.addEventListener('click', () => {
      startGoogleOAuthLogin();
    });
    els.authTabLogin?.addEventListener('click', () => setAuthMode('login'));
    els.authTabRegister?.addEventListener('click', () => setAuthMode('register'));

    els.generateSessionIdBtn?.addEventListener('click', () => {
      if (!els.authSessionId || !apiAvailable) return;
      els.authSessionId.value = generatePrivateSessionId();
      els.authSessionId.focus();
    });

    els.togglePasswordBtn?.addEventListener('click', () => {
      const isCurrentlyText = els.authPassword?.type === 'text';
      setPasswordVisibility(!isCurrentlyText);
    });

    els.sessionAuthForm?.addEventListener('submit', handleAuthSubmit);
    els.sessionUpdateEmailForm?.addEventListener('submit', handleUpdateEmailSubmit);
    els.sessionLogoutBtn?.addEventListener('click', handleLogout);

    els.sessionSwitchBtn?.addEventListener('click', () => {
      showAuthViewWhileSignedIn = true;
      pendingEmailConfirmation = null;
      if (els.authPassword) els.authPassword.value = '';
      if (els.authPasswordConfirm) els.authPasswordConfirm.value = '';
      setPasswordVisibility(false);
      renderSessionModalView();
      if (els.sessionFeedback) els.sessionFeedback.textContent = '';
      if (authMethod === 'email') els.authEmail?.focus();
      else els.authSessionId?.focus();
    });

    els.authBackToActiveBtn?.addEventListener('click', () => {
      showAuthViewWhileSignedIn = false;
      renderSessionModalView();
      if (els.sessionFeedback) els.sessionFeedback.textContent = '';
    });

    els.sessionWatchRegion?.addEventListener('change', () => {
      persistSupabaseWatchRegion(els.sessionWatchRegion.value);
      refreshVisibleWatchPanels();
    });

    els.winnerWatchRegion?.addEventListener('change', () => {
      persistSupabaseWatchRegion(els.winnerWatchRegion.value);
      refreshVisibleWatchPanels();
    });

    els.watchModalRegion?.addEventListener('change', () => {
      persistSupabaseWatchRegion(els.watchModalRegion.value);
      refreshVisibleWatchPanels();
    });

    els.programWatchBtn?.addEventListener('click', () => {
      if (activeNoteItem) openWatchModal(activeNoteItem);
    });

    els.closeWatchModalBtn?.addEventListener('click', () => closeDialog(els.watchModal));

    els.winnerCloseBtn?.addEventListener('click', () => closeDialog(els.winnerModal));
    els.winnerSigninBtn?.addEventListener('click', async () => {
      const pickId = currentWinnerId;
      await closeDialog(els.winnerModal);
      openSessionModal('login', pickId);
    });
    els.winnerKeepBtn?.addEventListener('click', async () => {
      if (apiAvailable && !sessionState.authenticated) {
        const pickId = currentWinnerId;
        await closeDialog(els.winnerModal);
        openSessionModal('login', pickId);
        return;
      }
      const id = currentWinnerId;
      if (activeRoom && apiAvailable && sessionState.authenticated && id) {
        try {
          const item = catalogById.get(id) || { id };
          await recordPickedSelection(item);
          renderQueueList();
          renderSecondaryDossier(getFilteredEligible().length);
          showToast('Saved to My Watching (24h)!');
        } catch (err) {
          if (!err.handledAuth) {
            showToast(err.message || 'Unable to save pick.');
          }
          return;
        }
      }
      await closeDialog(els.winnerModal);
      els.tabQueue?.click?.();
    });
    els.winnerWatchedBtn?.addEventListener('click', async () => {
      const id = currentWinnerId;
      const rating = winnerDraftRating;
      const note = (els.winnerRatingNote?.value || '').trim().slice(0, 240);
      winnerDraftRating = null;
      if (els.winnerRatingNote) els.winnerRatingNote.value = '';
      await closeDialog(els.winnerModal);
      if (id) {
        const row = els.queueList?.querySelector(`[data-item-id="${id}"]`);
        await handleMarkWatched(id, row, { rating, note });
      }
    });
    els.winnerRestoreBtn?.addEventListener('click', async () => {
      if (isRoomGuest()) return;
      const id = currentWinnerId;
      await closeDialog(els.winnerModal);
      if (activeRoom?.isHost) {
        const session = getActiveSessionRecord();
        const inPersonal =
          session &&
          (session.activeQueue?.some((e) => e.id === id) ||
            session.archived?.some((e) => e.id === id));
        if (inPersonal) {
          const row = els.queueList?.querySelector(`[data-item-id="${id}"]`);
          await handleRestore(id, row);
        } else {
          showToast('Title remains available on the room reel.');
        }
        return;
      }
      if (id) {
        const row = els.queueList?.querySelector(`[data-item-id="${id}"]`);
        await handleRestore(id, row);
      }
    });

    els.roomNavBtn?.addEventListener('click', () => openRoomModal('create'));
    els.roomManageBtn?.addEventListener('click', () => openRoomModal('create'));
    els.roomCloseBtn?.addEventListener('click', () => closeDialog(els.roomModal));
    els.roomTabCreate?.addEventListener('click', () => setRoomModalTab('create'));
    els.roomTabJoin?.addEventListener('click', () => setRoomModalTab('join'));
    els.roomCreateForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await createRoom(els.roomHostNameInput?.value || '');
    });
    els.roomJoinForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const joined = await joinRoom(
        els.roomJoinCodeInput?.value || '',
        els.roomGuestNameInput?.value || '',
      );
      if (joined && els.roomModal?.open) {
        await closeDialog(els.roomModal);
      }
    });
    els.roomCopyLinkBtn?.addEventListener('click', () => copyRoomInviteLink());
    els.roomModalCopyBtn?.addEventListener('click', () => copyRoomInviteLink(els.roomFeedback));
    els.roomLeaveBtn?.addEventListener('click', leaveOrCloseRoom);
    els.roomModalLeaveBtn?.addEventListener('click', leaveOrCloseRoom);

    els.archiveSortRecent?.addEventListener('click', () => {
      if (archiveSortMode === 'recent') return;
      archiveSortMode = 'recent';
      renderArchiveList();
    });
    els.archiveSortTop?.addEventListener('click', () => {
      if (archiveSortMode === 'top_rated') return;
      archiveSortMode = 'top_rated';
      renderArchiveList();
    });

    els.sessionModal?.addEventListener('close', () => {
      if (!sessionState.authenticated) {
        pendingSaveId = null;
      }
    });

    els.winnerModal?.addEventListener('close', () => {
      winnerDraftRating = null;
      if (els.winnerRatingNote) els.winnerRatingNote.value = '';
      if (wheelMode === 'mood' && moodState && !spinInFlight) {
        renderPoolAndWheel(false);
      }
    });

    [els.sessionModal, els.winnerModal, els.watchModal, els.recommendModal, els.moodModal, els.roomModal].forEach((dlg) => {
      dlg?.addEventListener('click', (e) => {
        if (e.target === dlg) closeDialog(dlg);
      });
    });

    els.recommendedModeBtn?.addEventListener('click', () => {
      if (isRoomGuest() || spinInFlight || wheel.isSpinning() || !apiAvailable || recommendedCatalogItems.length === 0) {
        return;
      }
      if (wheelMode === 'mood') {
        moodState = null;
        wheelMode = preMoodWheelMode || 'sample';
      }
      wheelScope = wheelScope === 'recommended' ? 'all' : 'recommended';
      renderRecommendedNavControls();
      renderPoolAndWheel(false);
      motion.animateFilterChange(els.wheelShell);
      scheduleHostRoomFilterSync(true);
    });

    els.addMovieBtn?.addEventListener('click', openRecommendModal);
    els.recommendCloseBtn?.addEventListener('click', () => closeDialog(els.recommendModal));
    els.recLookupForm?.addEventListener('submit', handleAutofillSubmit);
    els.recManualBtn?.addEventListener('click', () => openManualReviewPanel());
    els.recEditTitle?.addEventListener('input', scheduleDuplicateCheck);
    els.recEditYear?.addEventListener('input', scheduleDuplicateCheck);
    els.recVoteDupBtn?.addEventListener('click', () => {
      if (!lastDupTarget) return;
      handleVoteRecommendation(lastDupTarget);
    });
    els.recAcceptBtn?.addEventListener('click', handleAcceptRecommendation);
    els.recClearBtn?.addEventListener('click', clearRecommendationEditor);
    els.recCopyInviteBtn?.addEventListener('click', handleCopyInviteLink);
    els.recSyncNowBtn?.addEventListener('click', handleSyncRecommendationsNow);
    els.recAdminUnlockBtn?.addEventListener('click', handleVerifyAdminPin);

    els.spinBtn?.addEventListener('click', handleSpin);
    els.reshuffleBtn?.addEventListener('click', () => {
      if (!isRoomGuest() && !spinInFlight && !wheel.isSpinning()) {
        renderPoolAndWheel(false);
        wheel.nudgeSettle();
      }
    });
    els.muteBtn?.addEventListener('click', () => {
      const nextMuted = !sound.isMuted();
      sound.setMuted(nextMuted);
      prefs.muted = sound.isMuted();
      savePrefs();
      renderMuteButton();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' || String(e.key || '').startsWith('Arrow')) {
        document.documentElement.classList.add('keyboard-nav');
      }
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const modalOpen =
        els.sessionModal?.open ||
        els.winnerModal?.open ||
        els.watchModal?.open ||
        els.recommendModal?.open ||
        els.moodModal?.open ||
        els.roomModal?.open;
      const popoverOpen = Boolean(els.subcategoryPopover && !els.subcategoryPopover.hidden);
      if (modalOpen || popoverOpen) return;

      const activeTag = (document.activeElement?.tagName || e.target?.tagName || '').toUpperCase();
      if (
        activeTag === 'INPUT' ||
        activeTag === 'TEXTAREA' ||
        activeTag === 'SELECT' ||
        document.activeElement?.isContentEditable ||
        e.target?.isContentEditable
      ) {
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        if (
          isRoomGuest() ||
          activeTag === 'BUTTON' ||
          activeTag === 'A' ||
          document.activeElement?.dataset?.selectable === 'true' ||
          e.target?.dataset?.selectable === 'true'
        ) {
          return;
        }
        e.preventDefault();
        handleSpin();
      } else if (e.key === '/') {
        if (isRoomGuest()) return;
        e.preventDefault();
        els.filterSearch?.focus();
      } else if (String(e.key || '').toLowerCase() === 'r') {
        if (!isRoomGuest() && !els.reshuffleBtn?.disabled && !spinInFlight && !wheel.isSpinning()) {
          renderPoolAndWheel(false);
          wheel.nudgeSettle();
        }
      } else if (String(e.key || '').toLowerCase() === 'm') {
        const nextMuted = !sound.isMuted();
        sound.setMuted(nextMuted);
        prefs.muted = sound.isMuted();
        savePrefs();
        renderMuteButton();
      }
    });
    document.addEventListener('pointerdown', () => {
      document.documentElement.classList.remove('keyboard-nav');
    }, { passive: true });
    document.addEventListener('touchstart', () => {
      document.documentElement.classList.remove('keyboard-nav');
    }, { passive: true });

    setupTabs();
  }

  async function refreshCatalogAndRecommendations({ preserveSlices = false } = {}) {
    if (!apiAvailable) return;
    const [catData, recData] = await Promise.all([
      apiJson('/api/catalog', { method: 'GET' }),
      apiJson('/api/recommendations', { method: 'GET' }),
    ]);
    applyCatalogAndRecommendations(catData, recData);
    populateSubcategories();
    renderRecommendedNavControls();
    renderMediumBreakdown();
    renderQueueList();
    renderArchiveList();
    renderPoolAndWheel(preserveSlices || spinInFlight || wheel.isSpinning());
    if (els.recommendModal?.open) {
      renderRecommendModalLists();
    }
  }

  function renderDuplicateBanner(dupStatus) {
    if (!els.recDuplicateBanner) return;
    if (!dupStatus || (!dupStatus.message && dupStatus.kind === 'none')) {
      lastDupKind = 'none';
      lastDupTarget = null;
      if (els.recDuplicateRow) els.recDuplicateRow.hidden = true;
      els.recDuplicateBanner.hidden = true;
      els.recDuplicateBanner.textContent = '';
      if (els.recVoteDupBtn) els.recVoteDupBtn.hidden = true;
      if (els.recAcceptBtn) els.recAcceptBtn.disabled = !apiAvailable || recMutationInFlight;
      return;
    }

    lastDupKind = dupStatus.kind || 'none';
    const existing = dupStatus.match || dupStatus.existing || null;
    if (lastDupKind === 'pending' && existing?.pendingId) {
      lastDupTarget = { pendingId: existing.pendingId };
    } else if (lastDupKind === 'active' && existing?.id) {
      lastDupTarget = { id: existing.id };
    } else {
      lastDupTarget = null;
    }

    if (els.recDuplicateRow) els.recDuplicateRow.hidden = false;
    els.recDuplicateBanner.hidden = false;
    els.recDuplicateBanner.classList.remove('is-warning', 'is-catalog', 'is-new');
    if (lastDupKind === 'pending' || lastDupKind === 'active') {
      els.recDuplicateBanner.classList.add('is-warning');
    } else if (lastDupKind === 'catalog') {
      els.recDuplicateBanner.classList.add('is-catalog');
    } else {
      els.recDuplicateBanner.classList.add('is-new');
    }
    els.recDuplicateBanner.textContent = dupStatus.message || '';
    if (els.recVoteDupBtn) {
      els.recVoteDupBtn.hidden = !lastDupTarget;
      const voteCount = Number.isInteger(existing?.votes) ? existing.votes : 1;
      els.recVoteDupBtn.textContent = `+1 Vote (${voteCount})`;
      els.recVoteDupBtn.disabled = !apiAvailable || recMutationInFlight;
    }
    if (els.recAcceptBtn) {
      els.recAcceptBtn.disabled =
        !apiAvailable || recMutationInFlight || lastDupKind === 'pending' || lastDupKind === 'active';
    }
  }

  async function runDuplicateCheck(title, year) {
    if (!apiAvailable || !isEmailAuthenticated()) return;
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) {
      renderDuplicateBanner(null);
      return;
    }
    const seq = ++dupCheckSeq;
    try {
      const data = await apiJson('/api/recommendations/check-duplicate', {
        method: 'POST',
        body: JSON.stringify({ title: cleanTitle, year: String(year || '').trim() }),
      });
      if (seq !== dupCheckSeq) return;
      renderDuplicateBanner(data?.duplicateStatus || null);
    } catch {
      // Ignore transient check failure
    }
  }

  function scheduleDuplicateCheck() {
    if (dupCheckTimer) clearTimeout(dupCheckTimer);
    dupCheckTimer = setTimeout(() => {
      runDuplicateCheck(els.recEditTitle?.value || '', els.recEditYear?.value || '');
    }, 220);
  }

  function openReviewPanelWithDraft(draft, source, duplicateStatus = null) {
    recAutofillSource = source === 'gemini' ? 'gemini' : 'manual';
    if (els.recAutofillSourcePill) {
      els.recAutofillSourcePill.textContent =
        recAutofillSource === 'gemini' ? 'Gemini Auto-Fill' : 'Manual Entry';
    }
    if (els.recEditTitle) els.recEditTitle.value = draft.title || '';
    if (els.recEditYear) els.recEditYear.value = draft.year || '';
    if (els.recEditLanguage) els.recEditLanguage.value = draft.language || 'English';
    if (els.recEditType) els.recEditType.value = draft.type || 'movie';
    if (els.recEditTier) els.recEditTier.value = draft.tier || 'underrated';
    if (els.recEditSubcategory) els.recEditSubcategory.value = draft.subcategory || 'Friend Recommendations';
    if (els.recEditFriend) els.recEditFriend.value = draft.recommendedBy || '';
    if (els.recEditSynopsis) els.recEditSynopsis.value = draft.synopsis || '';
    if (els.recSubmitFeedback) els.recSubmitFeedback.textContent = '';
    if (els.recReviewPanel) els.recReviewPanel.hidden = false;

    if (duplicateStatus) {
      renderDuplicateBanner(duplicateStatus);
    } else {
      runDuplicateCheck(draft.title || '', draft.year || '');
    }
  }

  function openManualReviewPanel(statusMessage = '') {
    if (apiAvailable && !requireEmailAuthForFeature('submit a friend recommendation')) return;
    if (statusMessage && els.recLookupStatus) {
      els.recLookupStatus.textContent = statusMessage;
    } else if (els.recLookupStatus) {
      els.recLookupStatus.textContent = '';
    }
    openReviewPanelWithDraft(
      {
        title: (els.recTitleInput?.value || '').trim(),
        year: (els.recYearHintInput?.value || '').trim(),
        language: 'English',
        type: els.recTypeSelect?.value || 'movie',
        tier: 'underrated',
        subcategory: 'Friend Recommendations',
        recommendedBy: (els.recFriendInput?.value || '').trim(),
        synopsis: '',
      },
      'manual',
    );
    els.recEditTitle?.focus();
  }

  function clearRecommendationEditor() {
    if (dupCheckTimer) {
      clearTimeout(dupCheckTimer);
      dupCheckTimer = null;
    }
    dupCheckSeq += 1;
    if (els.recTitleInput) els.recTitleInput.value = '';
    if (els.recFriendInput) els.recFriendInput.value = '';
    if (els.recYearHintInput) els.recYearHintInput.value = '';
    if (els.recTypeSelect) els.recTypeSelect.value = 'movie';
    if (els.recEditTitle) els.recEditTitle.value = '';
    if (els.recEditYear) els.recEditYear.value = '';
    if (els.recEditLanguage) els.recEditLanguage.value = '';
    if (els.recEditType) els.recEditType.value = 'movie';
    if (els.recEditTier) els.recEditTier.value = 'underrated';
    if (els.recEditSubcategory) els.recEditSubcategory.value = '';
    if (els.recEditFriend) els.recEditFriend.value = '';
    if (els.recEditSynopsis) els.recEditSynopsis.value = '';
    if (els.recLookupStatus) els.recLookupStatus.textContent = '';
    if (els.recSubmitFeedback) els.recSubmitFeedback.textContent = '';
    if (els.recReviewPanel) els.recReviewPanel.hidden = true;
    renderDuplicateBanner(null);
  }

  function renderRecommendModalLists() {
    const pending = Array.isArray(recommendationsState.pending) ? recommendationsState.pending : [];
    const active = Array.isArray(recommendationsState.active) ? recommendationsState.active : [];
    const quota = Number.isFinite(recommendationsState.quota) ? recommendationsState.quota : 5;
    const isModerator = !suggestOnlyMode;

    if (els.recInviteBanner) els.recInviteBanner.hidden = !suggestOnlyMode;
    if (els.recCopyInviteBtn) els.recCopyInviteBtn.hidden = !isModerator;
    if (els.recAdminBar) {
      els.recAdminBar.hidden = !isModerator || !recommendationsState.adminPinRequired;
    }

    if (els.recBatchProgressLabel) {
      els.recBatchProgressLabel.textContent = `Pending Batch · ${pending.length} / ${quota}`;
    }
    if (els.recBatchProgressFill) {
      const ratio = Math.max(0, Math.min(1, pending.length / Math.max(1, quota)));
      els.recBatchProgressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }
    if (els.recBatchTimer) {
      if (pending.length > 0 && Number.isFinite(recommendationsState.batchWindowStartedAt)) {
        const remaining = Math.max(
          0,
          recommendationsState.batchWindowStartedAt + DAY_MS - nowServerMs(),
        );
        els.recBatchTimer.textContent = formatDuration(remaining);
      } else {
        els.recBatchTimer.textContent = '—';
      }
    }
    if (els.recSyncNowBtn) {
      els.recSyncNowBtn.hidden = !isModerator;
      els.recSyncNowBtn.disabled =
        !isModerator || !apiAvailable || recMutationInFlight || pending.length === 0;
    }

    const createVoteBadge = (votes) => {
      const pill = document.createElement('span');
      pill.className = 'rec-vote-pill tabular';
      pill.textContent = `▲ ${Number.isInteger(votes) && votes >= 1 ? votes : 1}`;
      return pill;
    };

    const createVoteBtn = (target, votes) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rec-mini-btn rec-vote-btn';
      btn.textContent = votes > 1 ? `+1 (${votes})` : '+1';
      btn.disabled = !apiAvailable || recMutationInFlight;
      btn.addEventListener('click', () => handleVoteRecommendation(target));
      return btn;
    };

    if (els.recPendingCount) els.recPendingCount.textContent = String(pending.length);
    if (els.recPendingList) {
      els.recPendingList.innerHTML = '';
      if (pending.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'rec-empty-note';
        empty.textContent = 'No pending recommendations queued yet.';
        els.recPendingList.append(empty);
      } else {
        for (const entry of pending) {
          const li = document.createElement('li');
          li.className = 'rec-item-row';

          const titleEl = document.createElement('p');
          titleEl.className = 'rec-item-title';
          titleEl.append(`${entry.title} (${entry.year})`, createVoteBadge(entry.votes));

          const metaEl = document.createElement('p');
          metaEl.className = 'rec-item-meta';
          metaEl.textContent = `Rec. by ${entry.recommendedBy} · ${TYPE_LABELS[entry.type] || entry.type}`;

          const actionsEl = document.createElement('div');
          actionsEl.className = 'rec-item-actions';
          if (isModerator) {
            const remBtn = document.createElement('button');
            remBtn.type = 'button';
            remBtn.className = 'rec-mini-btn';
            remBtn.textContent = 'Remove';
            remBtn.disabled = !apiAvailable || recMutationInFlight;
            remBtn.addEventListener('click', () => handleRemoveRecommendation({ pendingId: entry.pendingId }));
            actionsEl.append(remBtn);
          }
          actionsEl.append(createVoteBtn({ pendingId: entry.pendingId }, entry.votes));

          li.append(titleEl, metaEl, actionsEl);
          els.recPendingList.append(li);
        }
      }
    }

    if (els.recActiveCount) els.recActiveCount.textContent = String(active.length);
    if (els.recActiveList) {
      els.recActiveList.innerHTML = '';
      if (active.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'rec-empty-note';
        empty.textContent = 'Sync at least 1 pick to unlock the Recommended wheel.';
        els.recActiveList.append(empty);
      } else {
        for (const entry of active) {
          const li = document.createElement('li');
          li.className = 'rec-item-row';

          const titleEl = document.createElement('p');
          titleEl.className = 'rec-item-title';
          titleEl.append(`${entry.title} (${entry.year})`, createVoteBadge(entry.votes));

          const sourceLabel = entry.source === 'catalog' ? 'Catalog Move' : 'All + Recommended';
          const metaEl = document.createElement('p');
          metaEl.className = 'rec-item-meta';
          metaEl.textContent = `Rec. by ${entry.recommendedBy} · ${sourceLabel}`;

          const actionsEl = document.createElement('div');
          actionsEl.className = 'rec-item-actions';

          const watchBtn = document.createElement('button');
          watchBtn.type = 'button';
          watchBtn.className = 'rec-mini-btn';
          watchBtn.textContent = 'Watch';
          watchBtn.addEventListener('click', () => openWatchModal(entry));
          actionsEl.append(watchBtn);

          if (isModerator) {
            const remBtn = document.createElement('button');
            remBtn.type = 'button';
            remBtn.className = 'rec-mini-btn';
            remBtn.textContent = 'Remove';
            remBtn.disabled = !apiAvailable || recMutationInFlight;
            remBtn.addEventListener('click', () => handleRemoveRecommendation({ id: entry.id }));
            actionsEl.append(remBtn);
          }
          actionsEl.append(createVoteBtn({ id: entry.id }, entry.votes));

          li.append(titleEl, metaEl, actionsEl);
          els.recActiveList.append(li);
        }
      }
    }
  }

  function openMoodModal() {
    if (isRoomGuest() || !els.moodModal) return;
    if (!requireEmailAuthForFeature('use the AI Mood Wheel')) return;
    if (els.moodFeedback) {
      els.moodFeedback.textContent = apiAvailable
        ? ''
        : 'Offline Preview · Start the server with GEMINI_API_KEY to curate AI mood wheels.';
    }
    if (els.moodBuildBtn) els.moodBuildBtn.disabled = !apiAvailable || moodInFlight;
    openDialog(els.moodModal);
    els.moodPromptInput?.focus();
  }

  async function handleMoodBuildSubmit(e) {
    e.preventDefault();
    if (isRoomGuest() || moodInFlight || spinInFlight || wheel.isSpinning()) return;
    const mood = (els.moodPromptInput?.value || '').trim();
    if (mood.length < 3) {
      if (els.moodFeedback) els.moodFeedback.textContent = 'Enter at least 3 characters describing your mood.';
      els.moodPromptInput?.focus();
      return;
    }
    if (!apiAvailable) {
      if (els.moodFeedback) els.moodFeedback.textContent = 'Start the local server to build AI mood wheels.';
      return;
    }

    moodInFlight = true;
    if (els.moodBuildBtn) {
      els.moodBuildBtn.disabled = true;
      els.moodBuildBtn.textContent = 'Curating…';
    }
    if (els.moodFeedback) els.moodFeedback.textContent = 'Asking Gemini to select matching titles…';

    try {
      const count = Number.parseInt(els.moodCountSelect?.value || '8', 10) || 8;
      const data = await apiJson('/api/mood-wheel', {
        method: 'POST',
        body: JSON.stringify({
          mood,
          count,
          filters: {
            ...activeFilters,
            mode: wheelScope === 'recommended' ? 'recommended' : 'all',
          },
          excludeIds: activeRoom || sessionState.authenticated ? [] : Array.from(guestExcludedIds),
        }),
      });

      if (!data.available) {
        if (els.moodFeedback) {
          els.moodFeedback.textContent = 'Gemini API key is not configured on the server.';
        }
        return;
      }
      if (data.failed || !Array.isArray(data.items) || data.items.length === 0) {
        if (els.moodFeedback) {
          const busy = data.reason === 'gemini_http_503' || data.reason === 'gemini_http_429';
          const authErr = data.reason === 'gemini_http_401' || data.reason === 'gemini_http_403';
          els.moodFeedback.textContent = busy
            ? 'Gemini is temporarily busy (high demand) — try again in a moment.'
            : authErr
              ? 'Gemini API key was rejected — check GEMINI_API_KEY in .env.'
              : 'No strong mood matches found in current filters — try broadening filters or rephrasing.';
        }
        return;
      }

      if (wheelMode === 'sample' || wheelMode === 'full') {
        preMoodWheelMode = wheelMode;
      }
      moodState = {
        mood,
        rationale: data.rationale || `AI curated ${data.items.length} picks`,
        items: data.items,
      };
      wheelMode = 'mood';
      await closeDialog(els.moodModal);
      renderPoolAndWheel(false);
      wheel.nudgeSettle();
      scheduleHostRoomFilterSync(true);
      showToast(`Loaded ${data.items.length} picks for "${mood}"`);
    } catch (err) {
      if (els.moodFeedback) els.moodFeedback.textContent = err.message || 'Unable to build mood wheel.';
    } finally {
      moodInFlight = false;
      if (els.moodBuildBtn) {
        els.moodBuildBtn.disabled = !apiAvailable;
        els.moodBuildBtn.textContent = 'Build Mood Wheel';
      }
    }
  }

  async function openRecommendModal() {
    if (!els.recommendModal) return;
    if (els.recLookupStatus) {
      els.recLookupStatus.textContent = !apiAvailable
        ? 'Offline Preview · Start the local server (npm start) to add and sync friend recommendations.'
        : isEmailAuthenticated()
          ? ''
          : 'Sign in with a verified Email account to autofill, submit, or vote on friend recommendations.';
    }
    if (els.recAutofillBtn) els.recAutofillBtn.disabled = !apiAvailable || autofillInFlight;
    if (els.recManualBtn) els.recManualBtn.disabled = !apiAvailable;
    renderRecommendModalLists();
    openDialog(els.recommendModal);

    if (apiAvailable) {
      try {
        await refreshCatalogAndRecommendations({ preserveSlices: true });
      } catch {
        // Keep currently rendered modal state if refresh fails transiently
      }
    }
  }

  async function handleAutofillSubmit(e) {
    e.preventDefault();
    if (autofillInFlight) return;
    if (!requireEmailAuthForFeature('use Gemini auto-fill')) return;

    const title = (els.recTitleInput?.value || '').trim();
    if (!title) {
      if (els.recLookupStatus) els.recLookupStatus.textContent = 'Enter a movie or show title first.';
      els.recTitleInput?.focus();
      return;
    }

    if (!apiAvailable) {
      openManualReviewPanel('Offline Preview · Start the local server to use Gemini auto-fill.');
      return;
    }

    autofillInFlight = true;
    if (els.recAutofillBtn) {
      els.recAutofillBtn.disabled = true;
      els.recAutofillBtn.textContent = 'Asking Gemini…';
    }
    if (els.recLookupStatus) {
      els.recLookupStatus.textContent = 'Looking up metadata via Google Gemini…';
    }

    try {
      const friendName = (els.recFriendInput?.value || '').trim();
      const yearHint = (els.recYearHintInput?.value || '').trim();
      const typeHint = els.recTypeSelect?.value || 'movie';

      const res = await apiJson('/api/recommendations/autofill', {
        method: 'POST',
        body: JSON.stringify({ title, yearHint, typeHint }),
      });

      if (!res.available) {
        openManualReviewPanel('Gemini API key is not configured on the server — enter details manually below.');
        return;
      }

      if (res.failed) {
        const busy = res.reason === 'gemini_http_503' || res.reason === 'gemini_http_429';
        const authErr = res.reason === 'gemini_http_401' || res.reason === 'gemini_http_403';
        const msg = busy
          ? 'Gemini is temporarily busy (high demand) — try again in a moment or fill details manually below.'
          : authErr
            ? 'Gemini API key was rejected — check GEMINI_API_KEY in .env or fill details manually below.'
            : 'Gemini could not respond right now — fill or edit details manually below.';
        openManualReviewPanel(msg);
        return;
      }

      if (!res.found || !res.draft) {
        openManualReviewPanel('No exact Gemini match found — check the title or enter details manually below.');
        return;
      }

      if (els.recLookupStatus) {
        els.recLookupStatus.textContent = 'Details filled by Gemini — review and edit anything below before accepting.';
      }
      openReviewPanelWithDraft(
        {
          ...res.draft,
          recommendedBy: friendName || 'Friend',
        },
        'gemini',
        res.duplicateStatus || null,
      );
    } catch (err) {
      if (els.recLookupStatus) {
        els.recLookupStatus.textContent = err.message || 'Auto-fill failed — you can still fill details manually.';
      }
      openManualReviewPanel(els.recLookupStatus?.textContent || '');
    } finally {
      autofillInFlight = false;
      if (els.recAutofillBtn) {
        els.recAutofillBtn.disabled = !apiAvailable;
        els.recAutofillBtn.textContent = 'Auto-Fill with Gemini';
      }
    }
  }

  async function handleAcceptRecommendation() {
    if (!apiAvailable || recMutationInFlight) return;
    if (!requireEmailAuthForFeature('submit a friend recommendation')) return;
    const payload = {
      title: (els.recEditTitle?.value || '').trim(),
      year: (els.recEditYear?.value || '').trim(),
      language: (els.recEditLanguage?.value || '').trim() || 'English',
      type: els.recEditType?.value || 'movie',
      tier: els.recEditTier?.value || 'underrated',
      subcategory: (els.recEditSubcategory?.value || '').trim() || 'Friend Recommendations',
      recommendedBy: (els.recEditFriend?.value || '').trim() || 'Friend',
      synopsis: (els.recEditSynopsis?.value || '').trim(),
      autofillSource: recAutofillSource,
    };

    if (!payload.title || !payload.year || !payload.synopsis) {
      if (els.recSubmitFeedback) {
        els.recSubmitFeedback.textContent = 'Title, release year, and synopsis are required.';
      }
      return;
    }

    recMutationInFlight = true;
    renderRecommendModalLists();
    if (els.recAcceptBtn) els.recAcceptBtn.disabled = true;
    if (els.recSubmitFeedback) els.recSubmitFeedback.textContent = 'Saving recommendation…';

    try {
      const data = await apiJson('/api/recommendations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      await refreshCatalogAndRecommendations({ preserveSlices: false });
      clearRecommendationEditor();
      const msg = data.autoSynced
        ? 'Batch quota reached — synced to Recommended!'
        : data.duplicateOfCatalog
          ? 'Accepted to Pending (catalog match will move to Recommended on sync).'
          : 'Accepted into Pending batch!';
      if (els.recLookupStatus) els.recLookupStatus.textContent = msg;
      showToast(msg);
    } catch (err) {
      if (els.recSubmitFeedback) {
        els.recSubmitFeedback.textContent = err.message || 'Unable to accept recommendation.';
      }
    } finally {
      recMutationInFlight = false;
      if (els.recAcceptBtn) {
        els.recAcceptBtn.disabled =
          !apiAvailable || lastDupKind === 'pending' || lastDupKind === 'active';
      }
      if (els.recommendModal?.open) {
        renderRecommendModalLists();
      }
    }
  }

  function getResolvedAdminPin() {
    return (els.recAdminPinInput?.value || adminPinToken || '').trim();
  }

  async function handleVerifyAdminPin() {
    if (!apiAvailable || recMutationInFlight) return;
    if (!requireEmailAuthForFeature('verify the moderator PIN')) return;
    const pin = (els.recAdminPinInput?.value || '').trim();
    if (!pin) {
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = 'Enter a moderator PIN first.';
      els.recAdminPinInput?.focus();
      return;
    }
    recMutationInFlight = true;
    try {
      await apiJson('/api/recommendations/verify-pin', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      adminPinToken = pin;
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = 'Moderator actions unlocked.';
      showToast('Moderator actions unlocked.');
    } catch (err) {
      adminPinToken = '';
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = err.message || 'Invalid moderator PIN.';
    } finally {
      recMutationInFlight = false;
      renderRecommendModalLists();
    }
  }

  async function handleCopyInviteLink() {
    const origin = global.location?.origin || '';
    const pathname = global.location?.pathname || '/';
    const inviteUrl = `${origin}${pathname}?suggest=1`;
    try {
      if (global.navigator?.clipboard?.writeText) {
        await global.navigator.clipboard.writeText(inviteUrl);
        if (els.recBatchFeedback) {
          els.recBatchFeedback.textContent = `Copied friend invite link: ${inviteUrl}`;
        }
        showToast('Copied friend invite link!');
        return;
      }
    } catch {
      // Fallback below
    }
    if (els.recBatchFeedback) {
      els.recBatchFeedback.textContent = `Share link: ${inviteUrl}`;
    }
    showToast('Friend invite link ready below.');
  }

  async function handleVoteRecommendation(target) {
    if (!apiAvailable || recMutationInFlight) return;
    if (!requireEmailAuthForFeature('vote on friend recommendations')) return;
    const reviewVisible = Boolean(els.recReviewPanel && !els.recReviewPanel.hidden);
    const voterName = (
      (reviewVisible ? els.recEditFriend?.value : '') ||
      els.recFriendInput?.value ||
      ''
    ).trim() || 'Friend';
    recMutationInFlight = true;
    renderRecommendModalLists();
    try {
      const data = await apiJson('/api/recommendations/vote', {
        method: 'POST',
        body: JSON.stringify({ ...target, voterName }),
      });
      await refreshCatalogAndRecommendations({ preserveSlices: true });
      const msg = data.alreadyVoted
        ? `${voterName} already voted for this title (${data.entry?.votes || 1}).`
        : `+1 vote recorded (${data.entry?.votes || 1} total)!`;
      if (els.recSubmitFeedback) els.recSubmitFeedback.textContent = msg;
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = msg;
      if (els.recVoteDupBtn && !els.recVoteDupBtn.hidden && data.entry) {
        els.recVoteDupBtn.textContent = `+1 Vote (${data.entry.votes || 1})`;
      }
      showToast(msg);
    } catch (err) {
      const msg = err.message || 'Unable to submit vote.';
      if (els.recSubmitFeedback) els.recSubmitFeedback.textContent = msg;
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = msg;
    } finally {
      recMutationInFlight = false;
      renderRecommendModalLists();
    }
  }

  async function handleSyncRecommendationsNow() {
    if (!apiAvailable || recMutationInFlight || suggestOnlyMode) return;
    if (!requireEmailAuthForFeature('sync recommendations')) return;
    const pin = getResolvedAdminPin();
    if (recommendationsState.adminPinRequired && !pin) {
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = 'Enter moderator PIN above before syncing.';
      els.recAdminPinInput?.focus();
      return;
    }
    recMutationInFlight = true;
    if (els.recSyncNowBtn) els.recSyncNowBtn.disabled = true;
    try {
      const data = await apiJson('/api/recommendations/sync', {
        method: 'POST',
        headers: pin ? { 'x-admin-pin': pin } : {},
        body: JSON.stringify(pin ? { pin } : {}),
      });
      if (pin) adminPinToken = pin;
      await refreshCatalogAndRecommendations({ preserveSlices: false });
      const msg = `Synced ${data.syncedCount || 0} recommendation(s) to Recommended!`;
      if (els.recLookupStatus) els.recLookupStatus.textContent = msg;
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = msg;
      showToast(msg);
    } catch (err) {
      if (err?.status === 403 || /PIN/i.test(err?.message || '')) {
        adminPinToken = '';
      }
      const msg = err.message || 'Unable to sync recommendations.';
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = msg;
      showToast(msg);
    } finally {
      recMutationInFlight = false;
      renderRecommendModalLists();
    }
  }

  async function handleRemoveRecommendation(target) {
    if (!apiAvailable || recMutationInFlight || suggestOnlyMode) return;
    if (!requireEmailAuthForFeature('remove recommendations')) return;
    const pin = getResolvedAdminPin();
    if (recommendationsState.adminPinRequired && !pin) {
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = 'Enter moderator PIN above before removing.';
      els.recAdminPinInput?.focus();
      return;
    }
    recMutationInFlight = true;
    renderRecommendModalLists();
    try {
      await apiJson('/api/recommendations/remove', {
        method: 'POST',
        headers: pin ? { 'x-admin-pin': pin } : {},
        body: JSON.stringify(pin ? { ...target, pin } : target),
      });
      if (pin) adminPinToken = pin;
      await refreshCatalogAndRecommendations({ preserveSlices: false });
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = 'Removed recommendation.';
      showToast('Removed recommendation.');
    } catch (err) {
      if (err?.status === 403 || /PIN/i.test(err?.message || '')) {
        adminPinToken = '';
      }
      const msg = err.message || 'Unable to remove recommendation.';
      if (els.recBatchFeedback) els.recBatchFeedback.textContent = msg;
      showToast(msg);
    } finally {
      recMutationInFlight = false;
      renderRecommendModalLists();
    }
  }

  async function syncExpiredRecommendationsBatch() {
    if (!apiAvailable || recSyncPollInFlight || spinInFlight || wheel.isSpinning()) return;
    const now = Date.now();
    if (now - lastRecSyncPollAt < 3000) return;
    recSyncPollInFlight = true;
    lastRecSyncPollAt = now;
    try {
      await refreshCatalogAndRecommendations({ preserveSlices: false });
    } catch {
      // Ignore transient poll failure
    } finally {
      recSyncPollInFlight = false;
    }
  }

  async function syncAuthoritativeExpiry() {
    if (!apiAvailable || !sessionState.authenticated || expirySyncInFlight) return;
    const now = Date.now();
    if (now - lastExpirySyncAt < 3000) return;
    expirySyncInFlight = true;
    lastExpirySyncAt = now;
    try {
      const meData = await apiJson('/api/sessions/me', { method: 'GET' });
      if (meData.authenticated && (meData.session || meData.supabaseUser)) {
        applySessionResponse(meData);
      } else {
        clearPrivateViewState();
      }
      renderQueueList();
      renderArchiveList();
      renderPoolAndWheel(Boolean(activeRoom));
    } catch {
      // Ignore transient poll failures
    } finally {
      expirySyncInFlight = false;
    }
  }

  function updateLiveCountdowns() {
    if (!onlineMode) return;
    const now = nowServerMs();

    const pendingBatch = Array.isArray(recommendationsState.pending) ? recommendationsState.pending : [];
    if (pendingBatch.length > 0 && Number.isFinite(recommendationsState.batchWindowStartedAt)) {
      const batchRemaining = Math.max(
        0,
        recommendationsState.batchWindowStartedAt + DAY_MS - now,
      );
      if (els.recBatchTimer) {
        els.recBatchTimer.textContent = formatDuration(batchRemaining);
      }
      if (batchRemaining <= 0 && apiAvailable) {
        syncExpiredRecommendationsBatch();
      }
    }

    const session = getActiveSessionRecord();
    if (!session) return;
    let expired = false;

    for (const entry of session.activeQueue) {
      const remaining = Math.max(0, entry.expiresAt - now);
      if (remaining <= 0) expired = true;
      const formatted = formatDuration(remaining);
      const ratio = Math.max(0, Math.min(1, remaining / DAY_MS)).toFixed(4);
      const el = els.queueList?.querySelector(`[data-countdown-id="${entry.id}"]`);
      if (el) el.textContent = formatted;
      const bar = els.queueList?.querySelector(`[data-progress-id="${entry.id}"]`);
      if (bar) bar.style.transform = `scaleX(${ratio})`;

      if (els.winnerModal?.open && entry.id === currentWinnerId) {
        if (els.winnerTimerReadout) els.winnerTimerReadout.textContent = formatted;
        if (els.winnerProgressFill) els.winnerProgressFill.style.transform = `scaleX(${ratio})`;
      }
    }

    if (expired) {
      if (apiAvailable) {
        syncAuthoritativeExpiry();
      } else if (reconcileOfflineExpired(now)) {
        renderQueueList();
        renderArchiveList();
        renderPoolAndWheel(false);
      }
    }
  }

  function setupOfflinePreview() {
    const allOffline = [...OFFLINE_PREVIEW_SLICES, ...OFFLINE_WATCHED_EXTRAS, ...OFFLINE_EXTRA_POOL];
    catalog = {
      items: allOffline,
      recommendedItems: [],
      subcategories: [
        '1. Sci-Fi, Speculative & Mind-Bending Movies',
        '2. Mystery, Neo-Noir & Psychological Thrillers',
        'Sci-Fi',
        'Mystery',
        'Neo-Noir',
        'Thriller',
      ],
    };
    normalCatalogItems = allOffline;
    recommendedCatalogItems = [];
    recommendationsState = {
      pending: [],
      active: [],
      suppressedCatalogIds: [],
      retired: [],
      quota: 5,
      batchWindowStartedAt: null,
      lastSyncedAt: null,
      geminiConfigured: false,
    };
    wheelScope = 'all';
    catalogById = new Map(allOffline.map((item) => [item.id, item]));
    onlineMode = true;
    apiAvailable = false;
    sessionState = { authenticated: false, session: null };

    const now = Date.now();
    const previewRemainingMs = (23 * 3600 + 14 * 60 + 8) * 1000;
    offlinePreviewSession = {
      id: 'offline-preview',
      activeQueue: [
        { id: '001', selectedAt: now - (DAY_MS - previewRemainingMs), expiresAt: now + previewRemainingMs },
        { id: '022', selectedAt: now - (DAY_MS - previewRemainingMs), expiresAt: now + previewRemainingMs },
      ],
      archived: [
        { id: '015', selectedAt: now - DAY_MS, expiredAt: now - 3600000, archivedReason: 'manual' },
        { id: '016', selectedAt: now - DAY_MS * 2, expiredAt: now - DAY_MS, archivedReason: 'manual' },
      ],
    };

    populateSubcategories();
    populateRecSubcategoryDatalist();
    renderRecommendedNavControls();
    renderSessionButton();
    renderMediumBreakdown();
    renderQueueList();
    renderArchiveList();
    const initialEligible = getFilteredEligible();
    const featured = initialEligible.find((i) => i.id === '018');
    const initialSample = featured
      ? [featured, ...initialEligible.filter((i) => i.id !== '018').slice(0, 23)]
      : initialEligible.slice(0, 24);
    wheelSlices = initialSample;
    wheel.setSlices(wheelSlices);
    const activeSlice = wheel.getActiveSlice();
    if (els.needleText) els.needleText.textContent = formatReadout(activeSlice);
    if (activeSlice) updateProgramNote(activeSlice);
    renderPoolAndWheel(true);
    setInterval(updateLiveCountdowns, 1000);
  }

  async function loadPublicConfig() {
    try {
      const res = await fetch('/api/config', { credentials: 'same-origin' });
      if (!res || !res.ok) return publicConfig;
      const data = await res.json().catch(() => null);
      if (data && typeof data === 'object') {
        publicConfig = {
          supabaseConfigured: Boolean(data.supabaseConfigured),
          supabaseUrl: typeof data.supabaseUrl === 'string' ? data.supabaseUrl : '',
          realtimeWsUrl: typeof data.realtimeWsUrl === 'string' ? data.realtimeWsUrl : '',
          supabasePublishableKey:
            typeof data.supabasePublishableKey === 'string' ? data.supabasePublishableKey : '',
        };
      }
    } catch {
      // Default cleanly to supabaseConfigured: false
    }
    return publicConfig;
  }

  function parseAuthRedirectHash(rawHash) {
    const trimmed = String(rawHash || '').replace(/^#/, '').trim();
    if (!trimmed) return null;
    const params = new URLSearchParams(trimmed);
    if (params.has('access_token')) {
      return {
        kind: 'tokens',
        accessToken: params.get('access_token') || '',
        refreshToken: params.get('refresh_token') || '',
        expiresIn: params.get('expires_in'),
        type: params.get('type') || '',
      };
    }
    if (params.has('error_description') || params.has('error')) {
      return {
        kind: 'error',
        message:
          params.get('error_description') ||
          params.get('error') ||
          'Email confirmation link is invalid or expired.',
      };
    }
    if (params.has('message')) {
      const msg = String(params.get('message') || '').trim();
      if (msg) {
        return {
          kind: 'message',
          message: msg,
        };
      }
    }
    return null;
  }

  function scrubLocationHash() {
    const cleanUrl = `${global.location?.pathname || '/'}${global.location?.search || ''}`;
    if (global.history && typeof global.history.replaceState === 'function') {
      global.history.replaceState(null, '', cleanUrl);
    }
    if (global.location && typeof global.location.hash === 'string' && global.location.hash) {
      global.location.hash = '';
    }
  }

  async function handleAuthRedirectHash() {
    const parsed = parseAuthRedirectHash(global.location?.hash || '');
    if (!parsed) return null;
    scrubLocationHash();
    if (parsed.kind === 'error') {
      return { completed: false, error: parsed.message };
    }
    if (parsed.kind === 'message') {
      return { completed: false, infoMessage: parsed.message };
    }
    if (!parsed.accessToken) {
      return { completed: false, error: 'Missing access token in confirmation redirect.' };
    }
    try {
      const payload = {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
      };
      if (parsed.expiresIn !== null && parsed.expiresIn !== '') {
        const num = Number(parsed.expiresIn);
        if (Number.isFinite(num) && num > 0) payload.expiresIn = num;
      }
      const data = await apiJson('/api/supabase-auth/complete', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      pendingEmailChange = null;
      applySessionResponse(data);
      guestExcludedIds.clear();
      await refreshCatalogAndRecommendations({ preserveSlices: true }).catch(() => {});
      return { completed: true, type: parsed.type || '', data };
    } catch (err) {
      return {
        completed: false,
        error: err?.message || 'Unable to complete email sign-in.',
      };
    }
  }

  async function handleAuthCallbackParams() {
    const rawSearch = String(global.location?.search || '');
    if (!rawSearch) return null;

    const params = new URLSearchParams(rawSearch);
    const code = String(params.get('code') || '').trim();
    const errorMessage = String(params.get('error_description') || params.get('error') || '').trim();
    if (!code && !errorMessage) return null;

    const nextSearch = buildCleanOAuthSearch(rawSearch);
    const cleanUrl = `${global.location?.pathname || '/'}${nextSearch ? `?${nextSearch}` : ''}${global.location?.hash || ''}`;
    if (global.history && typeof global.history.replaceState === 'function') {
      global.history.replaceState(null, '', cleanUrl);
    }

    if (errorMessage) {
      return { completed: false, error: errorMessage };
    }

    try {
      const data = await apiJson('/api/supabase-auth/oauth/callback', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      pendingEmailChange = null;
      applySessionResponse(data);
      guestExcludedIds.clear();
      await refreshCatalogAndRecommendations({ preserveSlices: true }).catch(() => {});
      return { completed: true, data };
    } catch (err) {
      return {
        completed: false,
        error: err?.message || 'Could not complete Google sign-in. Please try again.',
      };
    }
  }

  async function init() {
    purgeLegacySessionsStorage();
    prefs = loadPrefs();
    const searchParams = new URLSearchParams(global.location?.search || '');
    suggestOnlyMode = searchParams.get('suggest') === '1';
    const initialRoomCode = extractRoomCodeFromInput(searchParams.get('room') || '');
    applyTheme(prefs.theme, { persist: false, refreshCanvas: true });
    if (typeof prefs.muted === 'boolean' && prefs.muted !== sound.isMuted()) {
      sound.setMuted(prefs.muted);
    }
    syncRegionSelects(prefs.watchRegion);
    syncSearchClearButton();

    renderMuteButton();
    renderSessionButton();
    renderPoolFilterButtons();
    setupEventListeners();
    motion.setupResponsiveScroll();

    wheel.setSlices(OFFLINE_PREVIEW_SLICES);

    if (global.location.protocol === 'file:') {
      setupOfflinePreview();
      motion.playIntro();
      return;
    }

    try {
      const [catRes, , recRes] = await Promise.all([
        fetch('/api/catalog', { credentials: 'same-origin' }),
        loadPublicConfig(),
        fetch('/api/recommendations', { credentials: 'same-origin' }).catch(() => null),
      ]);

      if (!catRes.ok) {
        setupOfflinePreview();
        motion.playIntro();
        return;
      }

      const catData = await catRes.json();
      const recData = recRes && recRes.ok ? await recRes.json().catch(() => null) : null;
      applyCatalogAndRecommendations(catData, recData);
      onlineMode = true;
      apiAvailable = true;

      const hashOutcome = await handleAuthRedirectHash();
      const callbackOutcome = await handleAuthCallbackParams();
      const meRes = await fetch('/api/sessions/me', { credentials: 'same-origin' }).catch(() => null);

      if (meRes && meRes.ok) {
        const meData = await meRes.json().catch(() => null);
        syncServerClock(meData?.serverNow);
        if (meData?.authenticated && (meData?.session || meData?.supabaseUser)) {
          applySessionResponse(meData);
        } else if (!hashOutcome?.completed && !callbackOutcome?.completed) {
          applySessionResponse({ authenticated: false });
        }
      } else if (!hashOutcome?.completed && !callbackOutcome?.completed) {
        applySessionResponse({ authenticated: false });
      }

      populateSubcategories();
      renderRecommendedNavControls();
      renderSessionButton();
      renderMediumBreakdown();
      renderQueueList();
      renderArchiveList();
      renderPoolAndWheel(false);
      renderRoomUi();
      setInterval(updateLiveCountdowns, 1000);
      motion.playIntro();

      if (callbackOutcome?.completed) {
        showToast('Signed in with Google!');
      } else if (callbackOutcome?.error) {
        showToast(callbackOutcome.error);
      } else if (hashOutcome?.completed) {
        showToast(
          hashOutcome.type === 'email_change'
            ? 'Email change confirmed — signed in with your updated email!'
            : 'Email confirmed — signed in!',
        );
      } else if (hashOutcome?.infoMessage) {
        showToast(hashOutcome.infoMessage);
      } else if (hashOutcome?.error) {
        showToast(hashOutcome.error);
      }

      if (initialRoomCode) {
        await joinRoom(initialRoomCode);
      } else if (suggestOnlyMode) {
        openRecommendModal();
      }
    } catch {
      setupOfflinePreview();
      motion.playIntro();
    }
  }

  global.CR = global.CR || {};
  global.CR.app = {
    getSessionState: () => sessionState,
    getPublicConfig: () => ({ ...publicConfig }),
    getActiveRoom: () => activeRoom,
    apiJson,
    clearPrivateViewState,
    openSessionModal,
    openWatchModal,
    openRoomModal,
    createRoom,
    joinRoom,
    leaveOrCloseRoom,
    getWatchRegion,
    setWatchRegion,
    createStarRatingControl,
  };

  init();
})(window);
