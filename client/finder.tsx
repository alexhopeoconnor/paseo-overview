import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { OverviewModel } from "../shared/model";
import type { OverviewTheme } from "../shared/renderer";
import { searchEntities, type SearchResult } from "./search";

export interface FinderProps {
  model: OverviewModel;
  query: string;
  theme: OverviewTheme;
  onQuery(query: string): void;
  onChoose(result: SearchResult): void;
  onClose(): void;
  /** True when a host/project selection narrows the supplied catalogue. */
  filtered?: boolean;
  /** Explicitly clear project filtering and search again; never inferred by Finder. */
  onShowAllProjects?(): void;
}

const resultKind = (kind: SearchResult["kind"]): string =>
  kind === "project" ? "Project" : kind === "workspace" ? "Workspace" : "Agent";
const RESULT_LIMIT = 100;

interface FinderButtonProps {
  label: string;
  testID: string;
  theme: OverviewTheme;
  onPress(): void;
  primary?: boolean;
}

function FinderButton({ label, testID, theme, onPress, primary = false }: FinderButtonProps) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
    onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.button, {
      borderColor: focused ? emphasis : primary ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : primary ? theme.surface : "transparent",
    }]}>
    <Text style={[styles.buttonText, { color: primary ? emphasis : theme.foreground }]}>{label}</Text>
  </Pressable>;
}

function FinderResult({ result, theme, onChoose }: {
  result: SearchResult;
  theme: OverviewTheme;
  onChoose(result: SearchResult): void;
}) {
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const kind = resultKind(result.kind);
  const emphasis = theme.selection ?? theme.accent;
  return <Pressable testID={`overview-finder-result:${result.id}`} nativeID={`overview-finder-result-${result.id}`}
    accessibilityRole="button" accessibilityLabel={`${kind}. ${result.title}. ${result.context}`}
    onPress={() => onChoose(result)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={[styles.result, {
      borderColor: focused ? emphasis : theme.border,
      backgroundColor: pressed ? theme.background : theme.surface,
    }]}>
    <View style={styles.resultHeading}>
      <Text style={[styles.resultKind, { color: theme.muted }]}>{kind}</Text>
      <Text selectable style={[styles.resultTitle, { color: theme.foreground }]}>{result.title}</Text>
    </View>
    <Text selectable style={[styles.resultContext, { color: theme.muted }]}>{result.context}</Text>
  </Pressable>;
}

/** Composable finder content. The coordinator owns its modal, focus and Escape behavior. */
export function Finder({
  model, query, theme, onQuery, onChoose, onClose,
  filtered = false, onShowAllProjects,
}: FinderProps) {
  const [inputFocused, setInputFocused] = useState(false);
  const matches = useMemo(() => searchEntities(model, query, RESULT_LIMIT + 1), [
    model.hosts, model.projects, model.workspaces, model.nodes, model.edges, query,
  ]);
  const limited = matches.length > RESULT_LIMIT;
  const results = useMemo(() => limited ? matches.slice(0, RESULT_LIMIT) : matches, [matches, limited]);
  const trimmed = query.trim();
  const emphasis = theme.selection ?? theme.accent;

  return <View testID="overview-finder-content" accessibilityLabel="Find work"
    style={[styles.content, { backgroundColor: theme.surface }]}>
    <View style={styles.heading}>
      <View style={styles.headingText}>
        <Text accessibilityRole="header" style={[styles.title, { color: theme.foreground }]}>Find work</Text>
        <Text style={[styles.scope, { color: theme.muted }]}>
          Search scope: all projects, workspaces and agents in the selected catalogue. Host and project filters still apply.
        </Text>
      </View>
      <FinderButton label="Close finder" testID="overview-finder-close" theme={theme} onPress={onClose} />
    </View>
    <TextInput testID="overview-finder" nativeID="overview-finder-input"
      accessibilityRole="search" accessibilityLabel="Find projects, workspaces and agents" autoFocus
      value={query} onChangeText={onQuery} placeholder="Find projects, workspaces and agents"
      placeholderTextColor={theme.muted} autoCapitalize="none" autoCorrect={false}
      onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)}
      style={[styles.input, {
        color: theme.foreground, backgroundColor: theme.background,
        borderColor: inputFocused ? emphasis : theme.border,
      }]} />
    <View style={styles.searchActions}>
      <Text accessibilityLiveRegion="polite" style={[styles.resultCount, { color: theme.muted }]}>
        {trimmed ? limited ? `Showing first ${RESULT_LIMIT} matching results. Refine your search.`
          : `${results.length} matching ${results.length === 1 ? "result" : "results"}`
          : "Type a name, host, workspace or qualified ID."}
      </Text>
      {query ? <FinderButton label="Clear search" testID="overview-finder-clear" theme={theme}
        onPress={() => onQuery("")} /> : null}
    </View>
    {trimmed && results.length === 0 ? <View style={[styles.empty, { borderColor: theme.border }]}>
      <Text style={[styles.emptyTitle, { color: theme.foreground }]}>No matches in the selected catalogue</Text>
      <Text style={[styles.emptyDetail, { color: theme.muted }]}>Try another name or qualified ID. Search does not include chat history.</Text>
      {filtered && onShowAllProjects ? <FinderButton label="Show all projects and search again"
        testID="overview-finder-show-all" theme={theme} onPress={onShowAllProjects} primary /> : null}
    </View> : <FlatList
      testID="overview-finder-results"
      style={styles.results}
      contentContainerStyle={results.length === 0 ? styles.emptyResults : undefined}
      data={results}
      keyExtractor={result => `${result.kind}:${result.id}`}
      renderItem={({ item }) => <FinderResult result={item} theme={theme} onChoose={onChoose} />}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={7}
      removeClippedSubviews={false}
      ListEmptyComponent={!trimmed ? <Text style={[styles.prompt, { color: theme.muted }]}>Search includes settled and folded agents. Choose a result to reveal its real location.</Text> : null}
    />}
  </View>;
}

const styles = StyleSheet.create({
  content: { flex: 1, minWidth: 0, minHeight: 0, padding: 16, gap: 12 },
  heading: { flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: 12 },
  headingText: { flex: 1, minWidth: 220, gap: 4 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  scope: { fontSize: 12, lineHeight: 17 },
  button: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  buttonText: { fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  input: { minHeight: 44, borderWidth: 2, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, fontSize: 16, lineHeight: 22 },
  searchActions: { minHeight: 44, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  resultCount: { flex: 1, minWidth: 180, fontSize: 12, lineHeight: 17 },
  results: { flex: 1, minHeight: 0 },
  result: { minHeight: 64, borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 8, gap: 5 },
  resultHeading: { flexDirection: "row", alignItems: "flex-start", flexWrap: "wrap", gap: 8 },
  resultKind: { width: 76, flexShrink: 0, fontSize: 12, lineHeight: 20, fontWeight: "600" },
  resultTitle: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  resultContext: { fontSize: 12, lineHeight: 17 },
  empty: { borderWidth: 1, borderRadius: 10, padding: 16, gap: 12 },
  emptyTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  emptyDetail: { fontSize: 12, lineHeight: 17 },
  emptyResults: { flexGrow: 1 },
  prompt: { fontSize: 14, lineHeight: 20, paddingVertical: 12 },
});
