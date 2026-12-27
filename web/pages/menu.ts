import { captureAttribution } from '../lib/attribution';
import { mountSiteMenu } from '../lib/site-menu';

// どのページに最初に来ても流入元を拾えるよう、会話画面以外のすべてのページで読むこのファイルで行う
captureAttribution(location.search);
mountSiteMenu();
