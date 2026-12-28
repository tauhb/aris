// Nút "Sắp gọn": autoLayout nằm ở @aris/contracts (bot dựng workflow dùng chung). Web xếp trên đồ ảo: cổng hở trong nhánh Song song
// coi như nối tới Gộp, nên Gộp nằm dưới các nhánh thay vì trôi lên cạnh bước Song song.
import { autoLayout as baseLayout } from '@aris/contracts/workflow-layout'
import { virtualEdgesOf, type Graph } from '@aris/contracts/workflows'

export { NODE_W, NODE_H } from '@aris/contracts/workflow-layout'
export const autoLayout = (graph: Graph) => baseLayout({ ...graph, edges: virtualEdgesOf(graph) })
