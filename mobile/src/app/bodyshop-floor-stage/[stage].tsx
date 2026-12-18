/** One "Floor tracking for Bodyshop" module: the floor board, showing only the cars at one stage. */
import { useLocalSearchParams } from 'expo-router'
import { FloorBoardView } from '../bodyshop-floor-board/index'
import { floorStageModule } from '../../lib/bodyshopFloor/floorStageModules'

export default function FloorStageScreen() {
  const { stage } = useLocalSearchParams<{ stage?: string }>()
  return <FloorBoardView stage={floorStageModule(stage)} />
}
