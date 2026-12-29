import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 86 / 56;
  return (
    <Svg
      accessibilityLabel="L7"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="21 36 86 56"
    >
      <ThemedPath
        d="M21 36H34V80.5H59V92H21V36ZM63 36H107V46L85.5 92H71.3L92.1 47.5H63V36Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
