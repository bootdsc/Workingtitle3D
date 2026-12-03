// Workingtitle3D: the page. Every feature lives in src/core/app/; this file starts them in the order
// the page needs (DOM first, then the view, then what wires into it, then the keys and the reopen).
import * as state from './app/state.js';
import * as shell from './app/shell.js';
import * as pool from './app/pool.js';
import * as commands from './app/commands.js';
import * as appearance from './app/appearance.js';
import * as viewtools from './app/viewtools.js';
import * as path from './app/path.js';
import * as docsync from './app/docsync.js';
import * as parts from './app/parts.js';
import * as inspector from './app/inspector.js';
import * as handles from './app/handles.js';
import * as files from './app/files.js';

state.start1();
shell.start1();
pool.start1();
shell.start2();
commands.start1();
appearance.start1();
commands.start2();
shell.start3();
commands.start3();
shell.start4();
viewtools.start1();
path.start1();
shell.start5();
viewtools.start2();
docsync.start1();
parts.start1();
inspector.start1();
parts.start2();
handles.start1();
parts.start3();
files.start1();
appearance.start2();
commands.start4();
files.start2();
