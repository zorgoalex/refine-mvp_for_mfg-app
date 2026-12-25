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

  function tellErp(type) {
    // nothing confidential in these messages; the ERP page checks where they come from
    if (inErp) window.parent.postMessage({source: PLUGIN_ID, type: type}, '*');
  }

  function ready() {
    tellErp('ready');
  }

  function Plugin() {}

  Plugin.prototype.initialize = function () {
    var element = document.createElement('style');
    element.id = PLUGIN_ID;
    element.textContent = style();
    document.head.appendChild(element);
    // the ERP shows the frame when the fonts are there, so nothing jumps before the eyes
    document.fonts.load('14px "Open Sans"', 'Чат').then(ready, ready);

    // An ended session leaves the chat on its own sign-in form, useless here: the ERP signs in again. The chat removes
    // its plugins on the way there, so the page itself is watched, not the state of the application.
    var timer = window.setInterval(function () {
      if (window.location.pathname !== (window.basename || '') + '/login') return;
      window.clearInterval(timer);
      tellErp('signed-out');
    }, 1000);
  };

  Plugin.prototype.uninitialize = function () {
    var element = document.getElementById(PLUGIN_ID);
    if (element) element.remove();
  };

  window.registerPlugin(PLUGIN_ID, new Plugin());
}());
