/*
 * The ERP look of the chat (docs/messenger.md). Colours come from the user's Mattermost theme, which the ERP backend
 * writes; here are the font, the shapes, and the panels the ERP page already has or the pilot does not use.
 */
(function () {
  'use strict';

  var PLUGIN_ID = 'erp-look';
  var FONT_PATH = (window.basename || '') + '/static/plugins/' + PLUGIN_ID + '/';
  var inErp = window.parent !== window;

  /*
   * The chat names its fonts in hundreds of rules: the names stay, the files behind them become the ERP font. The same
   * subsets as in src/ui-evolution (the files are copied here by bootstrap.sh).
   */
  var FONT_SUBSETS = {
    'cyrillic-ext': 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F',
    cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1E00-1E9F,U+1EF2-1EFF,U+20A0-20AB,U+20AD-20C0',
    latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212',
  };

  function fonts() {
    return ['Open Sans', 'Metropolis'].map(function (family) {
      return Object.keys(FONT_SUBSETS).map(function (subset) {
        return '@font-face{font-family:"' + family + '";font-style:normal;font-weight:400 700;font-display:swap;src:url("'
          + FONT_PATH + 'Onest-' + subset + '-400-700.woff2") format("woff2");unicode-range:' + FONT_SUBSETS[subset] + '}';
      }).join('');
    }).join('');
  }

  var RULES = [
    // the products, the brand and the help of the vendor
    '#switchProductMenuButton,#helpMenuPortal,#product_switch_menu{display:none!important}',
    // accounts come from the ERP
    '#introTextInvite,#inviteMembersButton,.SidebarChannelNavigator_inviteMembersLhsButton,#invitePeople{display:none!important}',
    // one card in the ERP page instead of a window inside a window
    '#root .main-wrapper,body.app__body #root .main-wrapper{margin:0;border-width:1px 0 0;border-radius:0}',
    '#global-header{padding:0 8px}',
    '#global-header .globalHeader-leftControls{flex:0 0 0;width:0}',
    '#global-header .globalHeader-centerControls{justify-content:flex-start}',
    // the shapes of the ERP controls
    '.AdvancedTextEditor__body{border-width:1px!important;border-radius:8px!important}',
    '.AdvancedTextEditor__body:focus-within{border-color:var(--button-bg)!important}',
    '.btn,.SidebarChannelNavigator_jumpToButton,.GlobalSearchNav>div{border-radius:8px!important}',
    '#SidebarContainer .SidebarChannel .SidebarLink{margin:1px 8px;width:calc(100% - 16px);border-radius:8px;padding-left:12px}',
    '#SidebarContainer .SidebarChannel.active .SidebarLink::before{display:none}',
    '#SidebarContainer .SidebarChannel.active .SidebarLink{color:var(--button-bg);font-weight:600}',
  ];

  function style() {
    return fonts() + RULES.join('');
  }

  function ready() {
    // nothing confidential in the message; the ERP page checks where it comes from
    if (inErp) window.parent.postMessage({source: PLUGIN_ID, type: 'ready'}, '*');
  }

  /*
   * Links to ERP screens. The ERP page says hello after «ready»: from then on its address is known, and a click on a link
   * there opens the screen in the ERP page around the chat instead of a new browser tab. Only pages allowed by the
   * frame-ancestors of the server can be that page.
   */
  var erpOrigin = null;
  var EDITORS = '#post_textbox,#reply_textbox';
  var lastEditor = null;

  function toErp(data) {
    window.parent.postMessage(Object.assign({source: PLUGIN_ID}, data), erpOrigin);
  }

  function onErpMessage(event) {
    if (event.source !== window.parent || !event.data || event.data.source !== 'erp') return;
    if (event.data.type === 'hello') erpOrigin = event.origin;
    if (event.data.type === 'insert' && event.origin === erpOrigin) insert(String(event.data.text));
    if (event.data.type === 'wake' && event.origin === erpOrigin) wake();
    if (event.data.type === 'show' && event.origin === erpOrigin) show(String(event.data.postId));
  }

  /** The text joins the message being written where the cursor was; the person sends it. */
  function insert(text) {
    var editor = lastEditor && lastEditor.isConnected ? lastEditor : document.querySelector(EDITORS);
    if (!editor || editor.disabled) return toErp({type: 'no-editor'});
    var before = editor.value.slice(0, editor.selectionStart);
    var after = editor.value.slice(editor.selectionEnd);
    var added = (before && !/\s$/.test(before) ? ' ' : '') + text + (/^\s/.test(after) ? '' : ' ');
    // through the setter of the browser: React takes the change for typing
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, before + added + after);
    editor.dispatchEvent(new Event('input', {bubbles: true}));
    editor.focus();
    editor.setSelectionRange(before.length + added.length, before.length + added.length);
  }

  function teamName() {
    return window.location.pathname.slice((window.basename || '').length).split('/')[1];
  }

  /**
   * The ERP page starts the chat ahead on a page without messages (backend, quietUrl), because an opened talk counts as
   * read. Now somebody looks: on to the last talk.
   */
  function wake() {
    window.WebappUtils.browserHistory.replace('/' + teamName());
  }

  function show(postId) {
    var team = teamName();
    if (/^[a-z0-9]{26}$/.test(postId)) window.WebappUtils.browserHistory.push('/' + team + '/pl/' + postId);
  }

  /**
   * The session has ended: the chat walks to its own sign-in form inside the page, past the proxy that would replace it
   * (backend, /messenger/signed-out). The ERP page signs in again.
   */
  var signedOut = false;
  function onRoute(location) {
    if (signedOut || location.pathname !== '/login') return;
    signedOut = true;
    document.documentElement.style.visibility = 'hidden';
    // nothing confidential in the message either
    window.parent.postMessage({source: PLUGIN_ID, type: 'signed-out'}, '*');
  }

  /** Something was written or read: the ERP page asks for its counters anew. One message for a burst of events. */
  var activityTimer = null;
  function activity() {
    if (!erpOrigin || activityTimer) return;
    activityTimer = setTimeout(function () { activityTimer = null; toErp({type: 'activity'}); }, 700);
  }

  function onFocus(event) {
    if (event.target.matches && event.target.matches(EDITORS)) lastEditor = event.target;
  }

  function onClick(event) {
    var link = event.target.closest && event.target.closest('a[href]');
    if (!erpOrigin || !link || link.origin !== erpOrigin) return;
    // the usual ways to ask the browser for a new tab stay
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    toErp({type: 'open', path: link.pathname + link.search + link.hash});
  }

  function listen(change) {
    window[change]('message', onErpMessage);
    document[change]('focusin', onFocus);
    document[change]('click', onClick, true);
  }

  function Plugin() {}

  Plugin.prototype.initialize = function (registry) {
    var element = document.createElement('style');
    element.id = PLUGIN_ID;
    element.textContent = style();
    document.head.appendChild(element);
    if (inErp) {
      listen('addEventListener');
      // for the whole life of the page: the plugins may be gone by the time of the sign-in form
      window.WebappUtils.browserHistory.listen(onRoute);
      ['posted', 'post_deleted', 'multiple_channels_viewed', 'post_unread', 'thread_read_changed'].forEach(function (name) {
        registry.registerWebSocketEventHandler(name, activity);
      });
    }
    // the ERP shows the frame when the fonts are there, so nothing jumps before the eyes
    document.fonts.load('14px "Open Sans"', 'Чат').then(ready, ready);
  };

  Plugin.prototype.uninitialize = function () {
    var element = document.getElementById(PLUGIN_ID);
    if (element) element.remove();
    listen('removeEventListener');
  };

  window.registerPlugin(PLUGIN_ID, new Plugin());
}());
