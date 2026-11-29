import { ScrollView, View, type ScrollViewProps } from 'react-native'

const takeTouch = () => true

// React Native gives a scroll view `flexGrow: 1`: inside a bubble sized by its content, in a thread that
// grows, the row would stretch the bubble to the thread's height (RER-476).
const fitContent = { flexGrow: 0 }

// A row that scrolls sideways inside a message. On iOS a scroll view stops scrolling while one of its
// ancestors holds the touch, and the bubble's tap that brings the time up (MessageTimeReveal) would
// hold it: the content takes the touch first, so the row scrolls and a swipe across it stays a swipe.
export function HorizontalScroll({ children, ...props }: ScrollViewProps) {
    return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} {...props} style={[fitContent, props.style]}>
            <View onStartShouldSetResponder={takeTouch}>{children}</View>
        </ScrollView>
    )
}
