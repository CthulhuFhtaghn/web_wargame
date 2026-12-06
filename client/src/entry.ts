// Picks the screen: the map editor (#editor) or the battle. The battle markup is kept,
// so the editor can start a test battle in the same page.
import { startBattle } from './main.ts';
import { startEditor } from './editor/editor.ts';

const battleHtml = document.body.innerHTML;

if (location.hash === '#editor') startEditor(battleHtml, startBattle);
else startBattle();
