package com.interceptsuite.proxybridge.ui;

import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.interceptsuite.proxybridge.R;

import java.util.List;
import java.util.function.Consumer;

/** A list of rounded card rows with an optional semantic badge. */
final class RowAdapter<T> extends RecyclerView.Adapter<RowAdapter.Holder> {
    interface Binder<T> {
        void bind(T item, int position, TextView title, TextView subtitle, TextView badge);
    }

    static final class Holder extends RecyclerView.ViewHolder {
        final TextView title;
        final TextView subtitle;
        final TextView badge;

        Holder(View row) {
            super(row);
            title = row.findViewById(R.id.title);
            subtitle = row.findViewById(R.id.subtitle);
            badge = row.findViewById(R.id.badge);
        }
    }

    private final List<T> items;
    private final Binder<T> binder;
    private final Consumer<T> onClick;

    RowAdapter(List<T> items, Binder<T> binder, Consumer<T> onClick) {
        this.items = items;
        this.binder = binder;
        this.onClick = onClick;
    }

    @NonNull
    @Override
    public Holder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
        return new Holder(LayoutInflater.from(parent.getContext()).inflate(R.layout.item_card_row, parent, false));
    }

    @Override
    public void onBindViewHolder(@NonNull Holder holder, int position) {
        holder.badge.setVisibility(View.GONE);
        binder.bind(items.get(position), position, holder.title, holder.subtitle, holder.badge);
        holder.itemView.setOnClickListener(view -> {
            int pos = holder.getBindingAdapterPosition();
            if (pos != RecyclerView.NO_POSITION) {
                onClick.accept(items.get(pos));
            }
        });
    }

    @Override
    public int getItemCount() {
        return items.size();
    }
}
