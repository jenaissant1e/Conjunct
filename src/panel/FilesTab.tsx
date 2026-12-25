import FilesPanel from '../code/FilesPanel'
import { ProjectSwitch } from '../code/Projects'
import SearchPanel from '../code/SearchPanel'
/** The file tree; typing in the search box puts the matches in its place. */
export default function FilesTab() {
  return <section className="cd-side" aria-label="Files"><header className="cd-sidehead"><ProjectSwitch /></header><SearchPanel><FilesPanel /></SearchPanel></section>
}
